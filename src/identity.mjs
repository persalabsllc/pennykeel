import {assertThat, isSampleAccount, memberDb} from './store.mjs';
import {identityKeyConfigured, openIdentity, sealIdentity} from './identity-crypto.mjs';

const purpose = 'contact-profile';
const regions = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY AS GU MP PR VI AA AE AP FM MH PW'.split(' '));
const blank = () => ({fullName:'', phone:'', address:{line1:'', line2:'', city:'', state:'', zip:''}});
const json = value => Response.json(value,{headers:{'Cache-Control':'private, no-store'}});

function field(value,max) {
  assertThat(typeof value === 'string' && !/[\p{Cc}]/u.test(value) && value.trim().length <= max,400,'Check the length and characters in your contact details.');
  return value.trim();
}

function normalizeProfile(input) {
  assertThat(input && typeof input === 'object' && input.address && typeof input.address === 'object' && !Array.isArray(input.address),400,'Send the complete contact form.');
  const fullName = field(input.fullName,150);
  const rawPhone = field(input.phone,30);
  let phone = '';
  if (rawPhone) {
    const parsed = /^(?:\+?1)?(\d{10})$/.exec(rawPhone.replace(/[()\s.\-]/g,''));
    assertThat(parsed,400,'Enter a US phone number, including the area code.');
    phone = '+1'+parsed[1];
  }
  const {line1,line2,city,state,zip} = input.address;
  const address = {line1:field(line1,160),line2:field(line2,100),city:field(city,100),state:field(state,2).toUpperCase(),zip:field(zip,10)};
  assertThat(!address.state || regions.has(address.state),400,'Enter a two-letter US state or territory.');
  assertThat(!address.zip || /^\d{5}(?:-\d{4})?$/.test(address.zip),400,'Enter a five-digit ZIP code or ZIP+4.');
  return {fullName,phone,address};
}

// Called after regular signed-in session and origin validation by the API dispatcher.
export async function handleIdentity(request,env,user,body) {
  const db = memberDb(env);
  const sample = isSampleAccount(user.email);
  const configured = identityKeyConfigured(env);
  const editable = !sample && configured;
  if (request.method === 'GET') {
    const row = await db.prepare('SELECT revision,encrypted_profile FROM contact_profiles WHERE member_id=?').bind(user.id).first();
    const profile = row?.encrypted_profile ? await openIdentity(env,user.id,purpose,row.encrypted_profile) : blank();
    return json({...profile,revision:row?.revision ?? 0,editable});
  }
  assertThat(request.method === 'POST',405,'Method unavailable.');
  assertThat(!sample,403,'Create a personal account to save contact details.');
  assertThat(configured,503,'Secure account settings are temporarily unavailable.');
  const expected = body?.revision;
  assertThat(Number.isSafeInteger(expected) && expected >= 0 && expected < Number.MAX_SAFE_INTEGER,400,'Refresh your contact details before saving.');
  const profile = normalizeProfile(body);
  const populated = profile.fullName || profile.phone || Object.values(profile.address).some(Boolean);
  const encrypted = populated ? await sealIdentity(env,user.id,purpose,profile) : null;
  // Keep a revision on clear to prevent an old open tab from restoring erased fields.
  const result = expected === 0
    ? await db.prepare('INSERT OR IGNORE INTO contact_profiles(member_id,revision,encrypted_profile) VALUES(?,1,?)').bind(user.id,encrypted).run()
    : await db.prepare('UPDATE contact_profiles SET revision=revision+1,encrypted_profile=? WHERE member_id=? AND revision=?').bind(encrypted,user.id,expected).run();
  assertThat(result.meta.changes > 0,409,'Your contact details changed in another session. Reload them and try again.');
  return json({...profile, revision:expected+1, editable});
}
