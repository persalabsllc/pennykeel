// Fail the build before a bad plan replaces the last good deployment.
// Run only the local Node suites, with no hosting or provider configuration.
import {spawnSync} from 'node:child_process';
import {readdirSync} from 'node:fs';

const tests=readdirSync('tests').filter(name=>name.endsWith('.test.mjs')).sort();
if(!tests.length) throw Error('Missing release tests');
const result=spawnSync(process.execPath,[
  '--test','--test-reporter=dot', '--test-timeout=60000',
  ...tests.map(name=>'tests/'+name)
],{env:{TZ:'UTC',PATH:process.env.PATH},stdio:'inherit'});
if(result.error) throw result.error;
if(result.status!==0) process.exit(result.status || 1);
