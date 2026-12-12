import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../local/database.mjs';
import {handleBilling,handleBillingWebhook,canUseFinance} from '../src/billing.mjs';

async function setup(){
  const DB=openDatabase(':memory:');
  for(const id of ['alpha','bravo']) await DB.prepare('INSERT INTO members(id,email,password_hash,password_salt,created_at) VALUES(?,?,?,?,?)')
    .bind(id,id+'@example.invalid','unused','unused',0).run();
  const env={DB,STRIPE_TEST_SECRET_KEY:'sk_test_example',STRIPE_TEST_PRICE_ID:'price_example',
    STRIPE_TEST_WEBHOOK_SECRET:'whsec_example',REQUIRE_TEST_SUBSCRIPTION:'1'};
  return {env,DB};
}
const req=(path,method='GET',body)=>new Request('https://house.example/api/billing/'+path,{method,
  headers:{'Content-Type':'application/json'},body:body && JSON.stringify(body)});
const sec=()=>Math.floor(Date.now()/1000);
async function signed(env,event,timestamp=sec(),secret=env.STRIPE_TEST_WEBHOOK_SECRET){
  const e=new TextEncoder(),body=JSON.stringify(event);
  const key=await crypto.subtle.importKey('raw',e.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig=Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',key,e.encode(timestamp+'.'+body))),x=>x.toString(16).padStart(2,'0')).join('');
  return new Request('https://house.example/api/billing/webhook',{method:'POST',body,
    headers:{'stripe-signature':'t='+timestamp+',v1='+sig}});
}

test('free sandbox stays available; operator-forced access fails closed with missing keys or live key',async()=>{
  const {env,DB}=await setup();
  try{
    assert.equal(await canUseFinance({DB},'alpha'),true);
    const cfg={...env,STRIPE_TEST_SECRET_KEY:'sk_live_example'};
    assert.equal(await canUseFinance(cfg,'alpha'),false);
    assert.equal((await (await handleBilling(req('status'),cfg,'alpha')).json()).configured,false);
    assert.equal((await handleBilling(req('checkout','POST'),cfg,'alpha',()=>{throw Error('network call');})).status,503);
  }finally{DB.close();}
});

test('test checkout maps the signed-in member server-side and retries with the same checkout idempotency key',async()=>{
  const {env,DB}=await setup(),keys=[];
  try{
    let created=0;
    const fetcher=async(url,o)=>{
      const path=new URL(url);
      assert.equal(path.origin,'https://api.stripe.com');assert.match(o.headers.Authorization,/sk_test_/);
      if(path.pathname==='/v1/customers'){created++;return Response.json({id:'cus_demo',livemode:false});}
      if(path.pathname==='/v1/subscriptions') return Response.json({data:[],has_more:false});
      assert.equal(path.pathname,'/v1/checkout/sessions');
      const form=new URLSearchParams(o.body);assert.equal(form.get('customer'),'cus_demo');assert.equal(form.get('line_items[0][price]'),'price_example');
      assert.equal(form.get('success_url'),'https://house.example/?billing=returned');keys.push(o.headers['Idempotency-Key']);
      return Response.json({id:'cs_test_demo',livemode:false,url:'https://checkout.stripe.com/c/pay/cs_test_demo'});
    };
    for(let i=0;i<2;i++){
      const result=await handleBilling(req('checkout','POST',{memberId:'bravo',price:'price_custom',return_url:'https://attacker.invalid'}),env,'alpha',fetcher);
      assert.equal(result.status,200);
    }
    assert.equal(created,1);assert.equal(keys[0],keys[1]);
    assert.equal((await(await handleBilling(req('status'),env,'alpha')).json()).hasCustomer,true);
    assert.equal((await(await handleBilling(req('status'),env,'bravo')).json()).hasCustomer,false);
    assert.equal(await canUseFinance(env,'alpha'),false);
    assert.equal((await handleBilling(req('portal','POST',{customer:'cus_demo'}),env,'bravo',fetcher)).status,409);
  }finally{DB.close();}
});

test('only verified test webhooks grant current-price access for the bound member; duplicate and late deliveries are safe',async()=>{
  const {env,DB}=await setup();
  try{
    await DB.prepare('INSERT INTO billing_members(member_id,customer_id) VALUES(?,?)').bind('alpha','cus_demo').run();
    const event={id:'evt_001',type:'customer.subscription.updated',livemode:false,
      data:{object:{customer:'cus_demo',status:'active',metadata:{member_id:'bravo'}}}};
    let status='active',calls=0;
    const fetcher=async()=>{calls++;return Response.json({data:[{customer:'cus_demo',livemode:false,created:1,
      current_period_end:sec()+3000,status,items:{data:[{price:{id:'price_example'}}]}}],has_more:false});};
    assert.equal((await handleBillingWebhook(await signed(env,event,sec(),'wrong'),env,fetcher)).status,400);
    assert.equal((await handleBillingWebhook(await signed(env,event,sec()-301),env,fetcher)).status,400);
    assert.equal((await handleBillingWebhook(await signed(env,{...event,livemode:true}),env,fetcher)).status,400);
    assert.equal(calls,0);
    assert.equal((await handleBillingWebhook(await signed(env,event),env,fetcher)).status,200);
    assert.equal(await canUseFinance(env,'alpha'),true);assert.equal(await canUseFinance(env,'bravo'),false);
    assert.equal((await handleBillingWebhook(await signed(env,event),env,fetcher)).status,200);assert.equal(calls,1);
    status='canceled';
    assert.equal((await handleBillingWebhook(await signed(env,{...event,id:'evt_002'}),env,fetcher)).status,200);
    assert.equal(await canUseFinance(env,'alpha'),false);
    assert.equal((await handleBillingWebhook(await signed(env,{...event,id:'evt_earlier',created:10}),env,fetcher)).status,200);
    assert.equal(await canUseFinance(env,'alpha'),false);
  }finally{DB.close();}
});

test('unknown customer and wrong price cannot unlock a household, and expired paid periods block access',async()=>{
  const {env,DB}=await setup();
  try{
    await DB.prepare('INSERT INTO billing_members(member_id,customer_id,status,access_until) VALUES(?,?,?,?)')
      .bind('alpha','cus_demo','active',sec()-1).run();
    assert.equal(await canUseFinance(env,'alpha'),false);
    const evt={id:'evt_330',livemode:false,type:'checkout.session.completed',data:{object:{customer:'cus_other'}}};
    assert.equal((await handleBillingWebhook(await signed(env,evt),env,()=>{throw Error('should not request');})).status,200);
    evt.data.object.customer='cus_demo';
    const wrong=async()=>Response.json({has_more:false,data:[{customer:'cus_demo',livemode:false,status:'active',created:1,
      current_period_end:sec()+3000,items:{data:[{price:{id:'price_other'}}]}}]});
    await handleBillingWebhook(await signed(env,evt),env,wrong);
    assert.equal(await canUseFinance(env,'alpha'),false);
  }finally{DB.close();}
});
