const fs=require('node:fs');
const crypto=require('node:crypto');
const inventory=require('./0001-current-inventory');
const catalogue=require('./0002-product-search-image-order');
const authorization=require('./0003-authorization-onboarding');
const socialPublishing=require('./0004-social-publishing');
const socialMessageSync=require('./0005-social-message-sync');
const instagramAccounts=require('./0006-instagram-accounts');
const optionalUserPhone=require('./0007-optional-user-phone');
const telegramOrders=require('./0008-telegram-orders');
const telegramMiniApp=require('./0009-telegram-miniapp-checkout');
// Normalize line endings so Git's Windows checkout conversion cannot alter identity.
const bytes = file => fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n');
module.exports=[{
  id:'0001-current-inventory',
  checksum:crypto.createHash('sha256').update(bytes(require.resolve('./0001-current-inventory'))).update('\n').update(bytes(inventory.schemaPath)).digest('hex'),
  up:inventory.up
},{
  id:'0002-product-search-image-order',
  checksum:crypto.createHash('sha256').update(bytes(require.resolve('./0002-product-search-image-order'))).digest('hex'),
  up:catalogue.up
},{
  id:'0003-authorization-onboarding',
  checksum:crypto.createHash('sha256').update(bytes(require.resolve('./0003-authorization-onboarding'))).digest('hex'),
  up:authorization.up
},{
  id:'0004-social-publishing',
  checksum:crypto.createHash('sha256').update(bytes(require.resolve('./0004-social-publishing'))).digest('hex'),
  up:socialPublishing.up
},{
  id:'0005-social-message-sync',
  checksum:crypto.createHash('sha256').update(bytes(require.resolve('./0005-social-message-sync'))).digest('hex'),
  up:socialMessageSync.up
},{
  id:'0006-instagram-accounts',
  checksum:crypto.createHash('sha256').update(bytes(require.resolve('./0006-instagram-accounts'))).digest('hex'),
  up:instagramAccounts.up
},{
  id:'0007-optional-user-phone',
  checksum:crypto.createHash('sha256').update(bytes(require.resolve('./0007-optional-user-phone'))).digest('hex'),
  up:optionalUserPhone.up
},{
  id:'0008-telegram-orders',
  checksum:crypto.createHash('sha256').update(bytes(require.resolve('./0008-telegram-orders'))).digest('hex'),
  up:telegramOrders.up
},{
  id:'0009-telegram-miniapp-checkout',
  checksum:crypto.createHash('sha256').update(bytes(require.resolve('./0009-telegram-miniapp-checkout'))).digest('hex'),
  up:telegramMiniApp.up
}];
