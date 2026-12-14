import test from 'node:test';
import assert from 'node:assert/strict';

// Exercise the real startup and 402 handlers without a browser or Stripe.
// Each import gets a fresh app and the minimum document needed for startup.
async function render(t,status,permissions) {
  const ready=Promise.withResolvers();
  const app={set innerHTML(value){ready.resolve(value);}};
  const element={addEventListener(){}};
  const bindings={
    window:element,location:{hash:'#accounts'},
    document:{...element,getElementById:id=>id==='app'?app:element},
    fetch:async (url,opts)=>{
      if(url==='/api/session')return Response.json({user:{id:'one',email:'one@example.test'}});
      assert.equal(opts.headers['X-PennyKeel-Member'],'one');
      if(url==='/api/state?include=workspace')return Response.json({error:'No subscription'},{status:402});
      if(url==='/api/security/mfa')return Response.json({enabled:true});
      if(url==='/api/billing/status')return Response.json({required:true,configured:true,testMode:true,hasCustomer:true,status});
      if(url==='/api/account/permissions')return Response.json(permissions);
      throw Error('Unexpected request');
    }
  };
  for(const [key,value] of Object.entries(bindings)){
    const original=globalThis[key];
    globalThis[key]=value;
    t.after(()=>{if(original===undefined)delete globalThis[key];else globalThis[key]=original;});
  }
  await import('../public/app.js?test='+status);
  return ready.promise;
}

test('abandoning test checkout leaves a visible retry path and portal',{timeout:5000},async t=>{
  const html=await render(t,'pending',{});
  assert.match(html,/Retry test checkout/);
  assert.match(html,/Manage test subscription/);
  assert.match(html,/No real charges/);
});

test('expired UI offers export, withdrawal and review erasure without opening a new checkout',{timeout:5000},async t=>{
  const html=await render(t,'expired',{review:'live',exportable:true,push:true,ai:true,sandbox:true,credit:true});
  for(const action of ['budget-export','pilot-erase','withdraw-push','withdraw-ai','credit-disconnect','plaid-disconnect','portal','account-close'])
    assert.ok(html.includes('data-action="'+action+'"'),action);
  assert.doesNotMatch(html,/data-action="checkout"/);
  assert.match(html,/Disconnect and erase private review/);
});
