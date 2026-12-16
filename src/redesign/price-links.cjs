"use strict";

// Stable row -> calculator option mapping. Never match by amount alone:
// different services often have identical prices. Each target is [field, option, multiplier, amount index].
// Dependent illustration options use a separate path starting with "@".
const links={
  thumbnail:[
    [["base",1],["base",2],["base",3]],
    [[["same",2],["same",3,2],["same",4,3]],[["new",2],["new",3,2]],["base",4],["background",2]],
    []
  ],
  illust:[
    [["@noncommercial",0],["@noncommercial",1],["@noncommercial",2]],
    [["@commercial",0],["@commercial",1],["@commercial",2]],
    [["@broadcast",0],["@broadcast",1],["@broadcast",2]],
    [null,["background",2],["background",3]],
    [["@concept",0],["@concept-style",1],["@concept-style",2],["outfit",1],["outfit",2]]
  ],
  "3d":[[],[["item",1],["item",2],["item",3]],[["background",1],["background",2],["background",3]]],
  live2d:[
    [["sd",1],["sd",2]],[["ld",1],["ld",2]],
    [["parts",2],["parts",3],["parts",4],["parts",5]],
    [["package",2],["package",3]]
  ],
  pixel:[
    [null,["cursor-use",1],["cursor-set",1],["cursor-char",1],["cursor-frame",1]],
    [null,["illust-use",1],["illust-size",1],["illust-size",2],["illust-size",3],["illust-frame",1],["illust-frame",2],["illust-frame",3],["illust-bg",1],["illust-bg-frame",1]],
    [null,["game-use",1],["game-size",1],["game-size",2],["game-size",3],["game-motion",1],["game-frame",1],["game-frame",2],["game-frame",3],["game-idle",1]]
  ],
  minecraft:[
    [["base",1],["base",2],["base",3]],
    [["base",4],[["duration",2],["duration",3,2],["duration",4,3]],["render",2],["model",2],[["edit",2],["edit",3,1,1]]]
  ],
  animation:[
    [["base",1],[["sheet",1],["sheet",2,3],["sheet",3,5]],[["illustration",1],["illustration",2,1,1]]],
    [["base",2],[["duration",1],["duration",2,2]],["editing",0]],
    [["filter",1],["transition",1],["cover",1],["typography",1]]
  ],
  branding:[
    [["base",1],["illustration",2],["illustration",3],["illustration",4],["background",2],["background",3]],
    [["base",2],["use",2],["use",4],["use",3],["mark",2],["mark",3],["mark",4]]
  ]
};
const digits=/\d[\d,]*/g;
const amounts=text=>(String(text).match(digits)||[]).map(x=>Number(x.replaceAll(",","")));
const fmt=n=>n.toLocaleString("ko-KR");
function normalizePrice(input, original) {
  const raw=String(input).trim(), shell=x=>x.replace(digits,"#").replace(/\s/g,"");
  const values=amounts(raw), defaults=amounts(original);
  if(!defaults.length || values.length!==defaults.length ||
     !values.every(v=>Number.isSafeInteger(v)&&v>0&&v<=1000000000) ||
     (values.length===2&&values[0]>values[1])) return null;
  if(!/^\+?\d[\d,]*(?:\s*~\s*\d[\d,]*)?$/.test(raw) && shell(raw)!==shell(original))return null;
  let i=0; return String(original).replace(digits,()=>fmt(values[i++]));
}
function options(schema,spec,id){
  if(!id.startsWith("@"))return spec.fields.find(f=>f.id===id)?.options;
  const name=id.slice(1), table=schema.illustration;
  return name==="concept"?table.concept:name==="concept-style"?table.styles.concept:table.illustration[name];
}
function bindRow(schema,spec,groupIndex,rowIndex){
  const link=links[spec.id]?.[groupIndex]?.[rowIndex];
  if(!link)return null;
  const original=spec.groups[groupIndex].rows[rowIndex][1];
  const defaults=amounts(original);
  const targets=(Array.isArray(link[0])?link:[link]).map(([id,index,multiplier=1,amountIndex=0])=>{
    const list=options(schema,spec,id), entry=list?.[index], field=spec.fields.find(f=>f.id===id);
    if(!entry || Number(entry[0])!==defaults[amountIndex]*multiplier)
      throw new Error("Price link mismatch: "+spec.id+"/"+groupIndex+"/"+rowIndex+"/"+id+"/"+index);
    return {entry,field,originalValue:Number(entry[0]),originalLabel:entry[1],originalFieldLabel:field?.label,multiplier,amountIndex};
  });
  const key="price-value:"+spec.id+":"+groupIndex+":"+rowIndex;
  return {key,original,apply(input){
    const normalized=normalizePrice(input,original);
    if(normalized===null)return false;
    const values=amounts(normalized);
    for(const target of targets){
      const {entry,field,originalValue,originalLabel,originalFieldLabel,multiplier,amountIndex}=target;
      const value=values[amountIndex]*multiplier;
      entry[0]=String(value);
      entry[1]=originalLabel.replaceAll(fmt(originalValue),fmt(value));
      if(field && originalFieldLabel.includes(fmt(originalValue)))field.label=originalFieldLabel.replaceAll(fmt(originalValue),fmt(value));
    }
    return true;
  }};
}
module.exports={normalizePrice,bindRow};
