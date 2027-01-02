const {runMigrations}=require('./migrate');
async function assertSchemaReady(pool) {
  const connection=await pool.getConnection();
  try {
    const status=await runMigrations({connection,migrations:require('./migrations'),mode:'status'});
    if(status.pending.length) throw Object.assign(new Error('Run explicit database migrations before starting services'),{code:'SCHEMA_MIGRATION_REQUIRED'});
    const {statements,columns}=require('./migrations/0001-current-inventory');
    for(const statement of statements()) {
      const table=statement.match(/^CREATE TABLE ([a-z_]+)/)[1];
      const actual=await columns(connection,table);
      const names=[...statement.matchAll(/^\s+([a-zA-Z_]+)\s+(?:INT|BIGINT|VARCHAR|CHAR|ENUM|DECIMAL|DATETIME|BOOLEAN|TEXT)\b/gm)].map(m=>m[1]).filter(n=>n!=='description');
      if(names.some(n=>!actual.has(n))) throw Object.assign(new Error('Required database columns are missing'),{code:'SCHEMA_MIGRATION_REQUIRED'});
    }
    const socialTables = {
      telegram_integrations: ['store_id','telegram_chat_id','telegram_channel_username','title','is_active','auto_publish','connection_version','connected_at','updated_at'],
      telegram_connection_requests: ['store_id','owner_user_id','token_digest','telegram_chat_id','telegram_channel_username','title','expires_at','status','error_message'],
      social_publish_jobs: ['id','store_id','product_id','product_name','image_path','platform','target_chat_id','connection_version','status','external_post_id','external_message_ids','publish_plan','message_receipts','next_part','sending','uncertain','retry_count','automatic_attempts','next_attempt_at','created_at','published_at','error_message'],
      social_publish_edits: ['publish_job_id','requested_revision','applied_revision','status','retry_count','automatic_attempts','error_message','next_attempt_at','edited_at','updated_at'],
      social_accounts: ['id','store_id','seller_id','platform','instagram_user_id','instagram_username','account_type','access_token_encrypted','token_expires_at','token_refreshed_at','refresh_after','connection_status','auto_publish','connected_at','updated_at'],
      instagram_oauth_requests: ['store_id','seller_id','session_version','state_digest','reconnect_account_id','expires_at','status','error_message'],
      instagram_posts: ['id','store_id','account_id','product_id','product_name','image_path','request_key','caption','image_paths','publish_plan','scheduled_at','next_attempt_at','status','sending','uncertain','retry_count','automatic_attempts','external_post_id','permalink','error_message','created_at','published_at'],
      telegram_order_drafts: ['id','token','store_id','telegram_user_id','telegram_chat_id','active_job_id','checkout_mode','customer_name','phone_number','location_lat','location_lon','delivery_method','delivery_address','uzpost_branch_index','uzpost_branch_name','uzpost_branch_address','status','expires_at','created_at','updated_at'],
      telegram_order_draft_items: ['id','draft_id','source_job_id','product_id','product_variant_id','art_no','product_name','colour','material','size','quantity','unit_price','created_at','updated_at'],
      telegram_orders: ['id','store_id','draft_id','customer_telegram_id','customer_name','phone_number','location_lat','location_lon','delivery_method','delivery_address','uzpost_branch_index','uzpost_branch_name','uzpost_branch_address','status','total','handled_by','handled_at','created_at','updated_at'],
      telegram_order_items: ['id','order_id','product_id','product_variant_id','art_no','product_name','colour','material','size','quantity','unit_price','line_total'],
      telegram_order_updates: ['update_id','processed_at'],
    };
    for (const [table, required] of Object.entries(socialTables)) {
      const actual = await columns(connection, table);
      if (required.some(name => !actual.has(name))) throw Object.assign(new Error('Required publishing columns are missing'), { code: 'SCHEMA_MIGRATION_REQUIRED' });
    }
  }finally{connection.release();}
}
module.exports={assertSchemaReady};
