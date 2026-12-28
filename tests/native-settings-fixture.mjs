// Native SettingsForms with an in-memory ConfigEditor persistence seam.
// Runtime schemas, form validation, revision checking and notifications are real.
export async function installSettings(ctx, dsh) {
 const { SettingsForms } = await dsh('dsh-settings');
 const { updateVolatile } = await dsh('cosmokit');
 const entries=[];
 ctx.provide('loader',{await:async()=>{}});
 ctx.provide('profileContext',{home:'/tmp/dsh-fixture-no-legacy-document'});
 ctx.provide('configEditor',{
  documentPath:'/tmp/dsh-fixture-in-memory',
  entries:()=>entries.filter(e=>e.fiber.state===2),
  configuration:()=>entries.filter(e=>e.fiber.state===2).map(entry=>({entry,inherited:{},override:entry.options.config})),
  async edit(entry,change){
   const next=change(entry.options.config,{});
   // Mirror dsh-config-editor: DSH 0.3+ calls fiber.resolveConfig(next), which runs
   // the internal/config waterfall before persistence; its result is used only for
   // validation. The RAW next value is stored, so a rejected edit leaves nothing.
   if(typeof entry.fiber.resolveConfig==='function') entry.fiber.resolveConfig(next);
   else entry.fiber.ctx.waterfall(entry.fiber,'internal/config',next,()=>next);
   const validated=entry.fiber.runtime.Config(next);
   // Since DSH 0.2.2 fiber.config is the raw value and the resolved volatile cells live in
   // effectiveConfig; before that fiber.config held them. CI pins the older Host.
   const cells=entry.fiber.effectiveConfig??entry.fiber.config;
   for(const [key,value] of Object.entries(validated))updateVolatile(cells[key],value);
   entry.options.config=next;
  }
 });
 const settings=new SettingsForms(ctx);
 const attach=(id,fiber,raw={})=>{entries.push({id,options:{id,config:raw},fiber});settings.describe();};
 attach.entries=entries;
 return attach;
}
