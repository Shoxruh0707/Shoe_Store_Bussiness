const crypto = require('node:crypto');
const { buildAnnouncement } = require('./announcement');
// Current Instagram API with Instagram Login permission names.
const SCOPES = ['instagram_business_basic', 'instagram_business_content_publishing'];
const LOCK = "CONCAT('ombor:ig:', LEFT(SHA2(DATABASE(),256),40))";

function instagramConfig(env) {
  if (env.INSTAGRAM_PUBLISHING_ENABLED !== 'true') return null;
  const appId = String(env.META_APP_ID || '').trim();
  const appSecret = String(env.META_APP_SECRET || '').trim();
  const loginConfigId = String(env.META_LOGIN_CONFIG_ID || '').trim();
  const redirectUri = String(env.META_REDIRECT_URI || '').trim();
  const version = String(env.INSTAGRAM_API_VERSION || 'v27.0');
  const unified = Boolean(loginConfigId);
  // Unified Login uses the Facebook Graph host even if an older deployment
  // still has INSTAGRAM_API_BASE_URL set to graph.instagram.com.
  const graph = new URL(unified ? 'https://graph.facebook.com' : (env.INSTAGRAM_API_BASE_URL || 'https://graph.instagram.com'));
  const redirect = new URL(redirectUri);
  const media = new URL(env.INSTAGRAM_MEDIA_BASE_URL || env.PUBLIC_URL || '');
  const key = Buffer.from(String(env.INSTAGRAM_TOKEN_ENCRYPTION_KEY || ''), 'base64');
  if (!/^\d{1,32}$/.test(appId) || !appSecret || key.length !== 32 || !/^v\d+\.\d+$/.test(version) ||
      graph.href !== `${unified ? 'https://graph.facebook.com' : 'https://graph.instagram.com'}/` || redirect.protocol !== 'https:' || redirect.username || redirect.password ||
      redirect.pathname !== '/api/integrations/instagram/callback' || redirect.hash || redirect.search ||
      media.protocol !== 'https:' || media.username || media.password || media.pathname !== '/' || media.search || media.hash ||
      !media.hostname.includes('.') || /^(localhost|\d+\.)|\.local$/i.test(media.hostname)) throw new Error('Invalid Instagram configuration');
  return { appId, appSecret, loginConfigId, unified, redirectUri, version, graphOrigin: graph.origin, mediaOrigin: media.origin, key };
}

class InstagramError extends Error {
  constructor(message, { retryable = false, uncertain = false, authorization = false, statusCode = 409 } = {}) {
    super(message);
    Object.assign(this, { retryable, uncertain, authorization, statusCode, expose: true });
  }
}

function identifier(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new InstagramError('Instagram returned an invalid account or media ID.');
  if (!/^\d{1,64}$/.test(String(value || ''))) throw new InstagramError('Instagram returned an invalid account or media ID.');
  return String(value);
}

function tokenResponse(data) {
  if (typeof data?.access_token !== 'string' || !data.access_token || !Number.isFinite(Number(data.expires_in)) || Number(data.expires_in) <= 0) {
    throw new InstagramError('Instagram did not return a valid long-lived token.');
  }
  return { token: data.access_token, expiresIn: Number(data.expires_in) };
}

function createInstagramClient(config, fetcher = fetch) {
  async function request(url, options = {}, publishing = false) {
    let response, data;
    try {
      response = await fetcher(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(30000) });
      // Meta may encode numeric IDs as JSON numbers. Preserve their original
      // digits instead of allowing JavaScript's number representation to round them.
      data = typeof response.text === 'function' ? JSON.parse(await response.text(), (key, value, context) => {
        if (['id','user_id'].includes(key) && typeof value === 'number' && context?.source && /^\d+$/.test(context.source)) return context.source;
        return value;
      }) : await response.json();
    } catch {
      throw new InstagramError('Instagram response unavailable.', { retryable: !publishing, uncertain: publishing });
    }
    if (!response.ok || data.error || data.error_type) {
      const code = Number(data.error?.code ?? data.code);
      const authorization = code === 190 || code === 102 || [10, 200].includes(code) || response.status === 401;
      const uncertain = publishing && (response.status >= 500 || (!data.error && !data.error_type));
      const transient = response.status >= 500 || response.status === 429 || data.error?.is_transient === true || [4, 17, 32, 613].includes(code);
      throw new InstagramError(authorization ? 'Instagram authorization expired or was revoked. Reconnect your account.' :
        `Instagram rejected the request (code ${Number.isInteger(code) ? code : response.status}).`,
      { authorization, retryable: transient && !uncertain && !authorization, uncertain });
    }
    return data;
  }
  function graphUrl(path, params = {}, versioned = true) {
    const url = new URL(`${config.graphOrigin}/${versioned ? `${config.version}/` : ''}${path}`);
    url.search = new URLSearchParams(params);
    return url;
  }
  function graph(token, path, params, method = 'GET', publishing = false) {
    const headers = { Authorization: `Bearer ${token}` };
    const options = { method, headers };
    if (method === 'POST') {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(params);
    }
    return request(graphUrl(path, method === 'GET' ? params : {}), options, publishing);
  }
  return {
    authorizationUrl(state) {
      if (config.unified) {
        const url = new URL('https://www.facebook.com/dialog/oauth');
        url.search = new URLSearchParams({ client_id: config.appId, config_id: config.loginConfigId,
          redirect_uri: config.redirectUri, response_type: 'code', state, prompt: 'login' });
        return url.href;
      }
      const url = new URL('https://www.instagram.com/oauth/authorize');
      url.search = new URLSearchParams({ client_id: config.appId, redirect_uri: config.redirectUri,
        response_type: 'code', scope: SCOPES.join(','), state, enable_fb_login: 'false', force_reauth: 'true' });
      return url.href;
    },
    async exchange(code) {
      if (config.unified) {
        const url = graphUrl('oauth/access_token', { client_id: config.appId, client_secret: config.appSecret,
          redirect_uri: config.redirectUri, code }, true);
        const result = await request(url);
        if (typeof result.access_token !== 'string' || !result.access_token) throw new InstagramError('Meta authorization did not return a valid access token.');
        const token = result.access_token;
        const accounts = await graph(token, 'me/assigned_instagram_accounts', { fields: 'id,username,account_type' });
        const profile = accounts.data?.[0] || accounts[0];
        if (!profile || !/^\d{1,64}$/.test(String(profile.id || '')) || typeof profile.username !== 'string' || !profile.username) {
          throw new InstagramError('No Instagram professional account was assigned to this configuration.');
        }
        return { token, expiresIn: Number(result.expires_in) > 0 ? Number(result.expires_in) : 315360000,
          accountId: String(profile.id), username: profile.username,
          accountType: String(profile.account_type || '').slice(0, 32) || null };
      }
      const form = new FormData();
      for (const [key, value] of Object.entries({ client_id: config.appId, client_secret: config.appSecret,
        grant_type: 'authorization_code', redirect_uri: config.redirectUri, code })) form.set(key, value);
      const result = await request(new URL('https://api.instagram.com/oauth/access_token'), { method: 'POST', body: form });
      const short = result.data?.[0] || result;
      if (typeof short.access_token !== 'string' || !short.access_token) throw new InstagramError('Instagram authorization failed.');
      if (short.permissions) {
        const permissions = Array.isArray(short.permissions) ? short.permissions : String(short.permissions).split(',');
        if (!SCOPES.every(scope => permissions.includes(scope))) throw new InstagramError('Grant both requested Instagram permissions to connect.');
      }
      const long = tokenResponse(await request(graphUrl('access_token', { grant_type: 'ig_exchange_token',
        client_secret: config.appSecret, access_token: short.access_token }, false)));
      const resultProfile = await graph(long.token, 'me', { fields: 'id,user_id,username,account_type' });
      const profile = resultProfile.data?.[0] || resultProfile;
      const accountId = identifier(profile.user_id);
      if (short.user_id != null && ![String(profile.id), accountId].includes(identifier(short.user_id))) throw new InstagramError('Instagram account identity mismatch.');
      if (typeof profile.username !== 'string' || !profile.username || profile.username.length > 255) throw new InstagramError('Instagram profile information is unavailable.');
      return { ...long, accountId, username: profile.username, accountType: String(profile.account_type || '').slice(0, 32) || null };
    },
    async refresh(token) {
      return tokenResponse(await request(graphUrl('refresh_access_token', { grant_type: 'ig_refresh_token', access_token: token }, false)));
    },
    forAccount(token, accountId) {
      const id = identifier(accountId);
      return {
        create: async params => identifier((await graph(token, `${id}/media`, params, 'POST')).id),
        status: async container => (await graph(token, identifier(container), { fields: 'status_code' })).status_code,
        async publish(container) {
          const data = await graph(token, `${id}/media_publish`, { creation_id: identifier(container) }, 'POST', true);
          try { return identifier(data.id); } catch { throw new InstagramError('Instagram publication ID unavailable. Check your account.', { uncertain: true }); }
        },
        async permalink(mediaId) {
          const data = await graph(token, identifier(mediaId), { fields: 'permalink' });
          const url = new URL(data.permalink);
          if (url.protocol !== 'https:' || !['www.instagram.com', 'instagram.com'].includes(url.hostname)) throw new InstagramError('Instagram permalink unavailable.');
          return url.href;
        }
      };
    }
  };
}

function encryptToken(config, token, storeId, accountId) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', config.key, iv);
  cipher.setAAD(Buffer.from(`${storeId}:instagram:${accountId}`));
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map(value => value.toString('base64')).join('.');
}

function decryptToken(config, encrypted, storeId, accountId) {
  try {
    const [iv, tag, data] = String(encrypted).split('.').map(value => Buffer.from(value, 'base64'));
    const cipher = crypto.createDecipheriv('aes-256-gcm', config.key, iv);
    cipher.setAAD(Buffer.from(`${storeId}:instagram:${accountId}`));
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(data), cipher.final()]).toString('utf8');
  } catch {
    throw new InstagramError('Instagram authorization is unavailable. Reconnect your account.', { authorization: true });
  }
}

function instagramDraft(products, config) {
  if (!products.length) throw new InstagramError('Product not found in this store.', { statusCode: 404 });
  const parts = buildAnnouncement(products);
  const photos = [...new Set(parts.flatMap(part => part.photos))].filter(photo => /^\/uploads\/[a-zA-Z0-9_\-]+\.jpe?g$/i.test(photo));
  const caption = parts.map(part => part.text).filter(Boolean).join('\n').slice(0, 2200).replace(/[\uD800-\uDBFF]$/, '');
  return { productName: products[0].name, caption, photos, maxPhotos: Number(config.version.match(/\d+/)[0]) >= 27 ? 20 : 10 };
}

async function withInstagramLock(pool, work, timeout = 5) {
  const connection = await pool.getConnection();
  let locked = false, reusable = false;
  try {
    const [[row]] = await connection.execute(`SELECT GET_LOCK(${LOCK},?) AS acquired`, [timeout]);
    reusable = true;
    if (Number(row.acquired) !== 1) throw new InstagramError('Instagram operation is busy. Try again shortly.', { retryable: true });
    locked = true;
    return await work(connection);
  } finally {
    try {
      if (locked) {
        const [[row]] = await connection.query(`SELECT RELEASE_LOCK(${LOCK}) AS released`);
        if (Number(row.released) !== 1) reusable = false;
      }
    } catch { reusable = false; }
    finally { if (reusable) connection.release(); else connection.destroy(); }
  }
}

function utcDate(value) { return new Date(value).toISOString().slice(0, 19).replace('T', ' '); }
function iso(value) { return value ? String(value).replace(' ', 'T') + 'Z' : null; }

module.exports = { instagramConfig, createInstagramClient, InstagramError, encryptToken, decryptToken, instagramDraft, withInstagramLock, utcDate, iso };
