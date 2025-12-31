// Observe the gate's actual spawn arguments and exit propagation from outside.
// Only child_process IO is injected; inventory and gate control flow run unchanged.
import { register } from 'node:module'
const target = new URL(
  '../../../scripts/' + (process.argv[2] || 'check-snapshot-http-outcome.mjs'),
  import.meta.url
).href
const sink = `import {execFileSync} from 'node:child_process';
export {execFileSync};
export function spawnSync(command,args) {
  console.log('SPAWN_PROBE:'+JSON.stringify({command,args}));
  if(args.includes('--inventory-only')) return {status:Number(process.env.SCOPE_INVENTORY_EXIT || 0)};
  return {status:37};
}`
const sinkUrl = `data:text/javascript,${encodeURIComponent(sink)}`
const loader = `export async function resolve(specifier,context,next) {
  if(specifier==='node:child_process' && context.parentURL===${JSON.stringify(target)})
    return {url:${JSON.stringify(sinkUrl)},shortCircuit:true};
  return next(specifier,context);
}`
register(`data:text/javascript,${encodeURIComponent(loader)}`, import.meta.url)
await import(target)
