import { serializedBytes } from '@/lib/byteSize';
import { MAX_STIMULUS_IMAGE_BYTES, validateStimulusImage, type StimulusImage } from './image';

export const STIMULUS_MILESTONE_KINDS = [
  'ready',
  'step',
  'action',
  'stuck',
  'completed',
  'custom',
] as const;

export type StimulusMilestoneKind = (typeof STIMULUS_MILESTONE_KINDS)[number];

export interface StimulusMilestoneEvent {
  atMs: number;
  kind: StimulusMilestoneKind;
  label: string;
  detail: string | null;
}

export const MAX_STIMULUS_EVENTS_PER_TURN = 50;
export const MAX_STIMULUS_LABEL_CHARS = 160;
export const MAX_STIMULUS_DETAIL_CHARS = 400;
export const MAX_STIMULUS_TURN_BYTES = 8_192;
export const STIMULUS_ID = /^[A-Za-z0-9_-]{1,200}$/;

const MAX_EXTERNAL_URL_CHARS = 4_096;
const BOOTSTRAP_ATTR = 'data-oi-stimulus-bootstrap';

const HEAD_OPEN_RE = /<head(?:\s[^>]*)?>/i;
const HTML_OPEN_RE = /<html(?:\s[^>]*)?>/i;
const DOCTYPE_RE = /^\s*<!doctype[^>]*>/i;
const BOOTSTRAP_TAG_RE = /<script\b[^>]*\bdata-oi-stimulus-bootstrap\b/i;
/** Comments and the bodies of script and style: whichever starts first in the text wins. */
const INERT_RE = /<!--[\s\S]*?(?:-->|$)|(<(script|style)\b[^>]*>)[\s\S]*?(?:<\/\2\s*>|$)/gi;

const BOOTSTRAP_SCRIPT_BODY = [
  '(function(){',
  'function installStorage(name){',
  'try{',
  'var nativeStore=window[name];',
  'if(nativeStore&&typeof nativeStore.getItem==="function"&&typeof nativeStore.setItem==="function"){',
  'var probe="__oi_storage_probe__";',
  'if(nativeStore.getItem(probe)===null){nativeStore.setItem(probe,"1");nativeStore.removeItem(probe);}',
  'return;',
  '}',
  '}catch(_err){}',
  'var data=Object.create(null);',
  'var mem={',
  'get length(){return Object.keys(data).length;},',
  'clear:function(){data=Object.create(null);},',
  'getItem:function(k){var s=String(k);return Object.prototype.hasOwnProperty.call(data,s)?data[s]:null;},',
  'key:function(i){var ks=Object.keys(data);var n=Number(i);var idx=Number.isFinite(n)?Math.trunc(n):0;return idx>=0&&idx<ks.length?ks[idx]:null;},',
  'removeItem:function(k){delete data[String(k)];},',
  'setItem:function(k,v){data[String(k)]=String(v);}',
  '};',
  'try{Object.defineProperty(window,name,{configurable:true,enumerable:true,get:function(){return mem;}});}catch(_err2){}',
  '}',
  'installStorage("localStorage");',
  'installStorage("sessionStorage");',
  'var host=window.openinterviewer&&typeof window.openinterviewer==="object"?window.openinterviewer:{};',
  'host.milestone=function(label,detail,kind){',
  'if(typeof label!=="string"||!label.trim())return;',
  'var payload={',
  'openinterviewer:"stimulus-event",',
  'kind:typeof kind==="string"&&kind.length>0?kind:"custom",',
  'label:label,',
  'detail:detail===undefined||detail===null?null:String(detail)',
  '};',
  'try{if(window.parent&&typeof window.parent.postMessage==="function"){window.parent.postMessage(payload,"*");}}catch(_err3){}',
  '};',
  'window.openinterviewer=host;',
  '})();',
].join('');

/** The static words a prototype's own HTML shows; the in-frame script may repeat only these. */
const MAX_ALLOWLIST_BYTES = 16_384;
/** The largest snapshot the frame draws, before it is scaled down to fit `MAX_STIMULUS_IMAGE_BYTES`. */
const SNAPSHOT_MAX_WIDTH = 960;
const SNAPSHOT_MAX_HEIGHT = 720;

/**
 * Runs inside the sandboxed frame, after the storage and milestone bootstrap.
 * It never reads what a participant typed: form controls, editable regions and
 * their subtrees are skipped, and a label is repeated only when every word of
 * it is in the prototype's static HTML (`C.allow`); otherwise only the tag or
 * role is named. `C.observe` turns the automatic milestones on; the picker
 * (a participant pointing at part of the prototype) works either way.
 * It splits text into words with the same pattern the host used for `allow`.
 */
const INTERACTION_SCRIPT_BODY = String.raw`(function(){
var C=__OI_CONFIG__;
var W=window,D=W.document;
if(!D||typeof D.addEventListener!=="function")return;
function post(m){try{W.parent.postMessage(m,"*");}catch(_e){}}
var WORD=new RegExp(C.word,"gu");
function words(s){return String(s).toLowerCase().match(WORD)||[];}
var A=Object.create(null);
for(var ai=0;ai<C.allow.length;ai++)A[C.allow[ai]]=1;
function stat(s,maxChars,maxWords){
s=String(s).replace(/\s+/g," ").trim();
if(!s||s.length>maxChars)return"";
var ws=words(s);
if(!ws.length||ws.length>maxWords)return"";
for(var i=0;i<ws.length;i++)if(!A[ws[i]])return"";
return s;
}
var PII='input,textarea,select,option,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="searchbox"],[role="combobox"],[role="spinbutton"]';
function isField(el){try{return!!el.matches(PII);}catch(_e){return true;}}
function inField(el){try{return!!el.closest(PII);}catch(_e){return true;}}
var QUIET={SCRIPT:1,STYLE:1,TEMPLATE:1,NOSCRIPT:1};
function textOf(el,limit){
var out="";
function walk(n,d){
if(d>8)return;
for(var c=n.firstChild;c&&out.length<limit;c=c.nextSibling){
if(c.nodeType===3)out+=c.nodeValue+" ";
else if(c.nodeType===1&&!QUIET[String(c.tagName).toUpperCase()]&&!inField(c))walk(c,d+1);
}
}
walk(el,0);
return out;
}
var ROLES={A:"link",BUTTON:"button",SUMMARY:"disclosure",DIALOG:"dialog",IMG:"image",CANVAS:"canvas",FORM:"form",NAV:"navigation",MAIN:"main",HEADER:"banner",FOOTER:"footer",ASIDE:"complementary",SECTION:"region",ARTICLE:"article",UL:"list",OL:"list",LI:"list item",TABLE:"table",P:"text",SVG:"graphic",VIDEO:"video",H1:"heading",H2:"heading",H3:"heading",H4:"heading",H5:"heading",H6:"heading",INPUT:"field",TEXTAREA:"field",SELECT:"field",LABEL:"label"};
function role(el){
var r=el.getAttribute("role");
if(r){r=r.split(/\s+/)[0].toLowerCase();if(/^[a-z-]{1,24}$/.test(r))return r;}
var t=String(el.tagName).toUpperCase();
if(t==="INPUT"&&/^(submit|button|reset|image)$/i.test(el.getAttribute("type")||""))return"button";
return ROLES[t]||"element";
}
function heading(el){var h=el.querySelector("h1,h2,h3,h4,h5,h6");return h&&!inField(h)?stat(textOf(h,200),80,10):"";}
function label(el){
if(inField(el))return"";
var s=stat(el.getAttribute("aria-label")||"",80,10);
if(s)return s;
if(String(el.tagName).toUpperCase()==="IMG")return stat(el.getAttribute("alt")||"",80,10);
var r=role(el);
if(r==="dialog"||r==="alertdialog")return heading(el)||stat(textOf(el,200),80,10);
return stat(textOf(el,200),80,10)||heading(el);
}
function describe(el){var r=role(el),l=label(el);return l?r+' "'+l+'"':r;}
function elementOf(e){var t=e.target;if(t&&t.nodeType!==1)t=t.parentElement;return t&&t.nodeType===1?t:null;}
var stamp=Object.create(null),sent=0,lastAction=0;
function emit(kind,lbl,detail,key,free){
var now=Date.now();
if(!free){
if(sent>=300)return;
var k=key||kind+"|"+lbl;
if(stamp[k]&&now-stamp[k]<(kind==="stuck"?5000:800))return;
if(kind==="action"){if(now-lastAction<300)return;lastAction=now;}
stamp[k]=now;
}
sent++;
post({openinterviewer:"stimulus-event",kind:kind,label:lbl,detail:detail==null?null:String(detail)});
}
var picking=false;
if(C.observe){
var lastAct=Date.now(),idleSent=false;
function act(){lastAct=Date.now();idleSent=false;}
function ready(){emit("ready","Opened prototype",null);}
if(D.readyState==="loading")D.addEventListener("DOMContentLoaded",ready,{once:true});else ready();
var HIT='button,a,[role="button"],[role="tab"],[role="menuitem"],summary,input[type="submit"],input[type="button"],input[type="reset"],input[type="image"]';
var taps=[];
D.addEventListener("click",function(e){
act();
if(picking)return;
var t=elementOf(e);
if(!t)return;
var hit=t.closest(HIT);
if(hit){emit("action","Pressed "+describe(hit),null);return;}
if(inField(t))return;
var now=Date.now(),x=e.clientX||0,y=e.clientY||0;
taps=taps.filter(function(p){return now-p.at<1500&&Math.abs(p.x-x)<=30&&Math.abs(p.y-y)<=30;});
taps.push({at:now,x:x,y:y});
if(taps.length>=3){taps=[];emit("stuck","Clicked repeatedly in the same place",describe(t));}
},true);
D.addEventListener("submit",function(e){
var f=e.target;
if(!f||f.nodeType!==1)return;
var s=e.submitter&&e.submitter.nodeType===1?" with "+describe(e.submitter):"";
emit("action","Submitted "+role(f)+s,null);
},true);
["pointerdown","keydown","wheel","touchstart","scroll"].forEach(function(n){D.addEventListener(n,act,true);});
W.addEventListener("focus",act);
D.addEventListener("visibilitychange",act);
setInterval(function(){
if(D.visibilityState==="hidden"||(typeof D.hasFocus==="function"&&!D.hasFocus()))return;
if(!idleSent&&Date.now()-lastAct>=25000){idleSent=true;emit("stuck","No activity for 25 seconds",null);}
},5000);
function where(){
var p=String(W.location.pathname||"");
if(p==="srcdoc"||p==="/srcdoc"||p==="blank")p="";
var v=(p.split(/[?&=;]/)[0])+(String(W.location.hash||"").split(/[?&=]/)[0]);
return v.replace(/\s+/g," ").slice(0,100);
}
function moved(){var w=where(),ws=w?words(w):[];emit("step",ws.length>0&&stat(ws.join(" "),80,10)?"Moved to "+w:"Moved to another view",null);}
W.addEventListener("hashchange",moved);
W.addEventListener("popstate",moved);
["pushState","replaceState"].forEach(function(m){
var h=W.history,o=h&&h[m];
if(typeof o!=="function")return;
h[m]=function(){var r=o.apply(this,arguments);try{moved();}catch(_e){}return r;};
});
if(typeof W.MutationObserver==="function"){
new W.MutationObserver(function(ms){
for(var i=0;i<ms.length;i++){
var t=ms[i].target;
if(t&&t.nodeType===1&&String(t.tagName).toUpperCase()==="DIALOG"&&t.hasAttribute("open")&&ms[i].oldValue===null)emit("step","Opened "+describe(t),null);
}
}).observe(D.documentElement,{attributes:true,attributeFilter:["open"],attributeOldValue:true,subtree:true});
}
function errorName(x){var n=x&&typeof x==="object"&&typeof x.name==="string"?x.name:"";return/^[A-Za-z]{1,40}$/.test(n)?n:"Error";}
W.addEventListener("error",function(e){emit("stuck","The prototype reported an error",errorName(e&&e.error));});
W.addEventListener("unhandledrejection",function(e){emit("stuck","The prototype reported an error",errorName(e&&e.reason));});
}
var HITS='a[href],button,summary,input,textarea,select,img,canvas,svg,video,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="switch"],[role="option"],[contenteditable]:not([contenteditable="false"])';
var CAND=HITS+',h1,h2,h3,h4,h5,h6,[role="heading"],p,li,label,dialog,form,nav,table,figure,[tabindex]:not([tabindex="-1"])';
var SKIP={HEAD:1,META:1,LINK:1,SCRIPT:1,STYLE:1,TITLE:1,NOSCRIPT:1,TEMPLATE:1,BASE:1,OPTION:1,OPTGROUP:1};
var cands=[],ci=-1,cur=null,ov=null,tmp=null,prev=null,cursorStyle=null;
function shown(el){
var r=el.getBoundingClientRect();
if(r.width<4||r.height<4)return false;
var cs=W.getComputedStyle(el);
return cs.display!=="none"&&cs.visibility!=="hidden"&&cs.opacity!=="0";
}
function pickable(t){
if(!t||t.closest("[data-oi-pick]"))return null;
var el=t.closest(HITS)||t;
return el===D.documentElement?D.body:el;
}
function box(el){
if(!ov){
ov=D.createElement("div");
ov.setAttribute("data-oi-pick","");
ov.setAttribute("aria-hidden","true");
ov.style.cssText="position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;border:3px solid #000;outline:3px solid #fff;margin:0;padding:0;";
(D.body||D.documentElement).appendChild(ov);
}
var r=el.getBoundingClientRect();
ov.style.left=r.left+"px";ov.style.top=r.top+"px";ov.style.width=r.width+"px";ov.style.height=r.height+"px";
}
function reposition(){if(cur)box(cur);}
function focusOn(el){
try{
if(tmp){tmp.removeAttribute("tabindex");tmp=null;}
if(!el.hasAttribute("tabindex")){el.setAttribute("tabindex","-1");tmp=el;}
el.focus({preventScroll:true});
}catch(_e){}
}
function move(d){
if(!cands.length)return;
ci=ci<0?(d>0?0:cands.length-1):(ci+d+cands.length)%cands.length;
cur=cands[ci];
try{cur.scrollIntoView({block:"nearest",inline:"nearest"});}catch(_e){}
focusOn(cur);
box(cur);
}
function onClick(e){e.preventDefault();e.stopImmediatePropagation();var el=pickable(elementOf(e));if(el)pick(el);}
function onHover(e){var el=pickable(D.elementFromPoint(e.clientX,e.clientY));if(el){cur=el;box(el);}}
function onHold(e){e.stopImmediatePropagation();}
function onKey(e){
var k=e.key;
if(k==="Escape"){e.preventDefault();e.stopImmediatePropagation();stopPicking();post({openinterviewer:"stimulus-pick-cancelled"});return;}
if(k==="Tab"){e.preventDefault();e.stopImmediatePropagation();move(e.shiftKey?-1:1);return;}
if(k==="Enter"){e.preventDefault();e.stopImmediatePropagation();if(cur)pick(cur);return;}
if(typeof k==="string"&&k.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey){e.preventDefault();e.stopImmediatePropagation();}
}
var HOLD=["pointerdown","pointerup","mousedown","mouseup","touchstart","touchend","dblclick","auxclick","keyup"];
function startPicking(){
if(picking)return;
picking=true;
prev=D.activeElement;
cands=[];ci=-1;
var all=D.querySelectorAll(CAND);
for(var i=0;i<all.length&&cands.length<400;i++){var el=all[i];if(!el.closest("[data-oi-pick]")&&shown(el))cands.push(el);}
cursorStyle=D.createElement("style");
cursorStyle.setAttribute("data-oi-pick","");
cursorStyle.textContent="*{cursor:crosshair!important}";
(D.head||D.documentElement).appendChild(cursorStyle);
D.addEventListener("click",onClick,true);
D.addEventListener("pointermove",onHover,true);
D.addEventListener("keydown",onKey,true);
HOLD.forEach(function(n){D.addEventListener(n,onHold,true);});
W.addEventListener("scroll",reposition,true);
W.addEventListener("resize",reposition);
try{W.focus();}catch(_e){}
move(1);
}
function stopPicking(){
if(!picking)return;
picking=false;
D.removeEventListener("click",onClick,true);
D.removeEventListener("pointermove",onHover,true);
D.removeEventListener("keydown",onKey,true);
HOLD.forEach(function(n){D.removeEventListener(n,onHold,true);});
W.removeEventListener("scroll",reposition,true);
W.removeEventListener("resize",reposition);
if(ov&&ov.parentNode)ov.parentNode.removeChild(ov);
if(cursorStyle&&cursorStyle.parentNode)cursorStyle.parentNode.removeChild(cursorStyle);
if(tmp){tmp.removeAttribute("tabindex");tmp=null;}
ov=null;cursorStyle=null;cur=null;cands=[];ci=-1;
try{if(prev&&prev!==D.body&&typeof prev.focus==="function")prev.focus({preventScroll:true});else if(D.activeElement&&typeof D.activeElement.blur==="function")D.activeElement.blur();}catch(_e){}
prev=null;
}
function bytes(u){return Math.floor((u.length-u.indexOf(",")-1)*3/4);}
function encode(cv){
var u=cv.toDataURL("image/png");
if(u.indexOf("data:image/png;base64,")===0&&bytes(u)>0&&bytes(u)<=C.maxBytes)return{mediaType:"image/png",data:u};
u=cv.toDataURL("image/jpeg",0.75);
if(u.indexOf("data:image/jpeg;base64,")===0&&bytes(u)>0&&bytes(u)<=C.maxBytes)return{mediaType:"image/jpeg",data:u};
return null;
}
function color(g,v,fallback){g.fillStyle="rgba(0,0,0,0)";g.fillStyle=v||fallback;}
function draw(target,vw,vh,s,withCanvases){
var cv=D.createElement("canvas");
cv.width=Math.max(1,Math.round(vw*s));cv.height=Math.max(1,Math.round(vh*s));
var g=cv.getContext("2d");
if(!g)return null;
g.scale(s,s);
g.fillStyle="#ffffff";g.fillRect(0,0,vw,vh);
[D.documentElement,D.body].forEach(function(n){if(!n)return;color(g,W.getComputedStyle(n).backgroundColor,"rgba(0,0,0,0)");g.fillRect(0,0,vw,vh);});
g.textBaseline="top";
var els=D.body?D.body.querySelectorAll("*"):[],n=0;
for(var i=0;i<els.length&&n<1500;i++){
var el=els[i],tag=String(el.tagName).toUpperCase();
if(SKIP[tag]||el.hasAttribute("data-oi-pick"))continue;
var field=isField(el);
if(!field&&inField(el))continue;
var r=el.getBoundingClientRect();
if(r.width<1||r.height<1||r.bottom<0||r.right<0||r.top>vh||r.left>vw)continue;
var cs=W.getComputedStyle(el);
if(cs.display==="none"||cs.visibility==="hidden"||cs.opacity==="0")continue;
n++;
color(g,cs.backgroundColor,"rgba(0,0,0,0)");
g.fillRect(r.left,r.top,r.width,r.height);
var bw=parseFloat(cs.borderTopWidth)||0;
if(bw>0&&cs.borderTopStyle!=="none"){g.strokeStyle="rgba(0,0,0,0)";g.strokeStyle=cs.borderTopColor||"#888";g.lineWidth=Math.min(bw,4);g.strokeRect(r.left+bw/2,r.top+bw/2,Math.max(0,r.width-bw),Math.max(0,r.height-bw));}
var pl=(parseFloat(cs.paddingLeft)||0)+(parseFloat(cs.borderLeftWidth)||0),pt=(parseFloat(cs.paddingTop)||0)+(parseFloat(cs.borderTopWidth)||0);
if(field){
g.strokeStyle="#555555";g.lineWidth=1;g.strokeRect(r.left+0.5,r.top+0.5,Math.max(0,r.width-1),Math.max(0,r.height-1));
g.font="12px sans-serif";g.fillStyle="#555555";g.fillText("[field]",r.left+6,r.top+Math.min(6,Math.max(0,(r.height-12)/2)),Math.max(0,r.width-12));
continue;
}
if(tag==="CANVAS"&&withCanvases){try{g.drawImage(el,r.left,r.top,r.width,r.height);}catch(_e){}}
if(tag==="IMG"||tag==="VIDEO"||tag==="SVG"){
g.strokeStyle="#888888";g.lineWidth=1;g.strokeRect(r.left+0.5,r.top+0.5,Math.max(0,r.width-1),Math.max(0,r.height-1));
g.font="12px sans-serif";g.fillStyle="#888888";g.fillText("[image]",r.left+6,r.top+6,Math.max(0,r.width-12));
continue;
}
var own="";
for(var c=el.firstChild;c;c=c.nextSibling)if(c.nodeType===3)own+=c.nodeValue+" ";
own=own.replace(/\s+/g," ").trim();
if(own){
var fs=Math.max(8,Math.min(40,parseFloat(cs.fontSize)||14));
g.font=(cs.fontStyle==="italic"?"italic ":"")+(parseInt(cs.fontWeight,10)>=600?"bold ":"")+fs+"px "+(cs.fontFamily||"sans-serif");
color(g,cs.color,"#000000");
g.fillText(stat(own,200,40)||"\u2022\u2022\u2022",r.left+pl,r.top+pt,Math.max(0,r.width-pl*2));
}
}
var tr=target.getBoundingClientRect(),lw=Math.max(4,5/s);
g.lineWidth=lw+4;g.strokeStyle="#ffffff";g.strokeRect(tr.left,tr.top,tr.width,tr.height);
g.lineWidth=lw;g.strokeStyle="#d6007f";g.strokeRect(tr.left,tr.top,tr.width,tr.height);
return cv;
}
function snapshot(target){
var vw=Math.max(1,W.innerWidth||D.documentElement.clientWidth||1),vh=Math.max(1,W.innerHeight||D.documentElement.clientHeight||1);
var s=Math.min(1,C.maxWidth/vw,C.maxHeight/vh);
var tries=[[s,true],[s,false],[s*0.6,false],[s*0.35,false]];
for(var i=0;i<tries.length;i++){
try{var cv=draw(target,vw,vh,tries[i][0],tries[i][1]);if(!cv)continue;var out=encode(cv);if(out)return out;}catch(_e){}
}
return null;
}
function pick(el){
var d=describe(el);
stopPicking();
emit("custom","Pointed to "+d,null,null,true);
var img=null;
try{img=snapshot(el);}catch(_e){}
if(img)post({openinterviewer:"stimulus-image",mediaType:img.mediaType,data:img.data});
else post({openinterviewer:"stimulus-pick-cancelled"});
}
W.addEventListener("message",function(e){
if(e.source!==W.parent)return;
var d=e.data;
if(!d||typeof d!=="object"||d.openinterviewer!=="stimulus-pick")return;
if(d.active===true)startPicking();else stopPicking();
});
})();`;

const BOOTSTRAP_OPEN_TAG = `<script ${BOOTSTRAP_ATTR}>`;

export interface StimulusBootstrapOptions {
  /** Emit milestones for what the participant does in the prototype (opt-in; off when omitted). */
  observeInteractions?: boolean;
  /** Let the participant point at part of the prototype and share a redacted view of it. */
  pointing?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStimulusMilestoneKind(value: unknown): value is StimulusMilestoneKind {
  return (
    typeof value === 'string' &&
    (STIMULUS_MILESTONE_KINDS as readonly string[]).includes(value)
  );
}

export function hasLoneSurrogate(value: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
    value
  );
}

function hasControlOrLoneSurrogate(value: string): boolean {
  return /[\u0000-\u001F\u007F]/.test(value) || hasLoneSurrogate(value);
}

function sliceUtf16Safe(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  let end = maxChars;
  if (end > 0) {
    const last = value.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  }
  return value.slice(0, end);
}

function normalizeInlineText(value: string, maxChars: number): string {
  const cleaned = value
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .trim();
  return sliceUtf16Safe(cleaned, maxChars).trimEnd();
}

/**
 * Validates and normalizes an untrusted wire array of stimulus milestone events
 * (enforcing count, character, control/surrogate, timestamp, and UTF-8 JSON byte bounds).
 */
export function validateStimulusMilestoneEvents(
  value: unknown
): StimulusMilestoneEvent[] | null {
  if (!Array.isArray(value) || value.length > MAX_STIMULUS_EVENTS_PER_TURN) {
    return null;
  }
  const events: StimulusMilestoneEvent[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    if (
      typeof item.atMs !== 'number' ||
      !Number.isFinite(item.atMs) ||
      item.atMs < 0 ||
      Math.trunc(item.atMs) > Number.MAX_SAFE_INTEGER
    ) {
      return null;
    }
    if (!isStimulusMilestoneKind(item.kind)) return null;
    if (
      typeof item.label !== 'string' ||
      item.label.trim().length === 0 ||
      item.label.length > MAX_STIMULUS_LABEL_CHARS ||
      hasControlOrLoneSurrogate(item.label)
    ) {
      return null;
    }
    let detail: string | null = null;
    if (item.detail !== null && item.detail !== undefined) {
      if (
        typeof item.detail !== 'string' ||
        item.detail.length > MAX_STIMULUS_DETAIL_CHARS ||
        hasControlOrLoneSurrogate(item.detail)
      ) {
        return null;
      }
      const trimmedDetail = item.detail.trim();
      detail = trimmedDetail.length > 0 ? trimmedDetail : null;
    }
    events.push({
      atMs: Math.trunc(item.atMs),
      kind: item.kind,
      label: item.label.trim(),
      detail,
    });
  }
  if (
    serializedBytes(events) > MAX_STIMULUS_TURN_BYTES ||
    serializedBytes(value) > MAX_STIMULUS_TURN_BYTES
  ) {
    return null;
  }
  return events;
}

/**
 * Validates an untrusted `window.postMessage` payload from a stimulus iframe
 * (`{ openinterviewer: 'stimulus-event', kind?, label, detail? }`).
 */
export function parseStimulusPostMessage(
  data: unknown,
  atMs: number
): StimulusMilestoneEvent | null {
  if (typeof atMs !== 'number' || !Number.isFinite(atMs) || atMs < 0) {
    return null;
  }
  if (!isRecord(data) || data.openinterviewer !== 'stimulus-event') {
    return null;
  }

  let kind: StimulusMilestoneKind = 'custom';
  if (data.kind !== undefined) {
    if (!isStimulusMilestoneKind(data.kind)) return null;
    kind = data.kind;
  }

  if (typeof data.label !== 'string') return null;
  const label = normalizeInlineText(data.label, MAX_STIMULUS_LABEL_CHARS);
  if (label.length === 0) return null;

  let detail: string | null = null;
  if (data.detail !== undefined && data.detail !== null) {
    if (typeof data.detail !== 'string') return null;
    const cleanedDetail = normalizeInlineText(data.detail, MAX_STIMULUS_DETAIL_CHARS);
    detail = cleanedDetail.length > 0 ? cleanedDetail : null;
  }

  return { atMs, kind, label, detail };
}

function trimEventsToBounds(
  candidates: readonly StimulusMilestoneEvent[]
): StimulusMilestoneEvent[] {
  let start = Math.max(0, candidates.length - MAX_STIMULUS_EVENTS_PER_TURN);
  let sliced = candidates.slice(start);
  while (sliced.length > 0 && serializedBytes(sliced) > MAX_STIMULUS_TURN_BYTES) {
    start += 1;
    sliced = candidates.slice(start);
  }
  return sliced;
}

/**
 * Appends a milestone event while enforcing both `MAX_STIMULUS_EVENTS_PER_TURN`
 * and `MAX_STIMULUS_TURN_BYTES` (UTF-8 JSON bytes), dropping oldest events first
 * so the latest interactions before the participant's answer are kept.
 */
export function appendBoundedStimulusEvent(
  events: readonly StimulusMilestoneEvent[],
  next: StimulusMilestoneEvent
): StimulusMilestoneEvent[] {
  if (serializedBytes([next]) > MAX_STIMULUS_TURN_BYTES) {
    return trimEventsToBounds(events);
  }
  return trimEventsToBounds([...events, next]);
}

/**
 * Checks that an external stimulus URL uses `https:`, carries no credentials,
 * names a valid host, and does not frame the OpenInterviewer installation's
 * own origin when `appOrigin` is supplied.
 */
export function isSafeExternalStimulusUrl(
  rawUrl: string,
  appOrigin?: string
): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_EXTERNAL_URL_CHARS ||
    /[\u0000-\u0020\u007F]/.test(trimmed)
  ) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;

  const host = parsed.hostname;
  if (
    host.length === 0 ||
    host.startsWith('.') ||
    host.endsWith('.') ||
    host.includes('..') ||
    parsed.origin === 'null'
  ) {
    return false;
  }

  if (appOrigin !== undefined) {
    let parsedApp: URL;
    try {
      parsedApp = new URL(appOrigin);
    } catch {
      return false;
    }
    if (parsedApp.origin === 'null' || parsed.origin === parsedApp.origin) {
      return false;
    }
  }

  return true;
}

/**
 * What counts as a word, for the host's allowlist and the frame's check alike:
 * a run of letters, digits and marks, with each Han character a word of its
 * own (Chinese text has no spaces between words).
 */
const WORD_PATTERN = '\\p{Script=Han}|(?:(?!\\p{Script=Han})[\\p{L}\\p{N}\\p{M}])+';

function words(text: string): string[] {
  return text.toLowerCase().match(new RegExp(WORD_PATTERN, 'gu')) ?? [];
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const TAG_RE = /<[a-zA-Z/!?](?:"[^"]*"|'[^']*'|[^>"'])*>/g;
const LABEL_ATTR_RE = /\s(?:aria-label|alt)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]{1,6});/gi, (_m, hex: string) => safeCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (_m, dec: string) => safeCodePoint(Number.parseInt(dec, 10)))
    .replace(/&([a-z][a-z0-9]*);/gi, (_m, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? ' ');
}

function safeCodePoint(value: number): string {
  return value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : ' ';
}

/** The words the prototype's own HTML shows (text and the labels `aria-label`/`alt` give), unique, in first-seen order, within `MAX_ALLOWLIST_BYTES` as JSON. */
function staticWords(html: string): string[] {
  const shown = html.replace(INERT_RE, ' ');
  const labels: string[] = [];
  const text = shown.replace(TAG_RE, (tag) => {
    for (const match of tag.matchAll(LABEL_ATTR_RE)) labels.push(match[1] ?? match[2] ?? '');
    return ' ';
  });
  const seen = new Set<string>();
  const kept: string[] = [];
  const encoder = new TextEncoder();
  let bytes = 2;
  for (const word of words(decodeEntities([text, ...labels].join(' ')))) {
    if (seen.has(word)) continue;
    seen.add(word);
    const cost = encoder.encode(word).length + 3;
    if (bytes + cost > MAX_ALLOWLIST_BYTES) break;
    bytes += cost;
    kept.push(word);
  }
  return kept;
}

/** Blanks comments and script/style bodies (keeping the length) so tags in them are never found. */
function maskInert(html: string): string {
  return html.replace(INERT_RE, (match, open: string | undefined) =>
    open ? open + ' '.repeat(match.length - open.length) : ' '.repeat(match.length)
  );
}

function interactionTag(html: string, options: StimulusBootstrapOptions): string {
  const config = JSON.stringify({
    observe: options.observeInteractions === true,
    word: WORD_PATTERN,
    allow: staticWords(html),
    maxBytes: MAX_STIMULUS_IMAGE_BYTES,
    maxWidth: SNAPSHOT_MAX_WIDTH,
    maxHeight: SNAPSHOT_MAX_HEIGHT,
  })
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return INTERACTION_SCRIPT_BODY.replace('__OI_CONFIG__', () => config);
}

/**
 * Injects an inline bootstrap script at the top of `<head>` (or the document
 * root) that polyfills `localStorage` and `sessionStorage` when a `null`-origin
 * sandboxed `srcdoc` iframe throws `SecurityError`, and exposes
 * `window.openinterviewer.milestone(label, detail, kind)`. With `options`, it
 * also carries the words of the prototype's static HTML so the frame can name
 * what a participant pressed or pointed at without ever repeating what they
 * typed: `observeInteractions` emits milestones automatically, `pointing`
 * answers the page's request to pick part of the prototype and draw a redacted
 * view of it.
 */
export function injectStimulusBootstrap(
  html: string,
  options?: StimulusBootstrapOptions
): string {
  const masked = maskInert(html);
  if (BOOTSTRAP_TAG_RE.test(masked)) return html;

  const interactive = options?.observeInteractions === true || options?.pointing === true;
  const tag = `${BOOTSTRAP_OPEN_TAG}${BOOTSTRAP_SCRIPT_BODY}${interactive ? interactionTag(html, options ?? {}) : ''}</script>`;

  const head = HEAD_OPEN_RE.exec(masked);
  if (head) {
    const at = head.index + head[0].length;
    return `${html.slice(0, at)}${tag}${html.slice(at)}`;
  }
  const root = HTML_OPEN_RE.exec(masked);
  if (root) {
    const at = root.index + root[0].length;
    return `${html.slice(0, at)}<head>${tag}</head>${html.slice(at)}`;
  }
  const doctype = DOCTYPE_RE.exec(masked);
  if (doctype) {
    const at = doctype.index + doctype[0].length;
    return `${html.slice(0, at)}${tag}${html.slice(at)}`;
  }
  return `${tag}${html}`;
}

/**
 * Validates a snapshot a stimulus frame posted after the participant pointed at
 * part of the prototype (`{ openinterviewer: 'stimulus-image', mediaType, data }`).
 */
export function parseStimulusImagePostMessage(data: unknown): StimulusImage | null {
  if (!isRecord(data) || data.openinterviewer !== 'stimulus-image') return null;
  return validateStimulusImage({ mediaType: data.mediaType, data: data.data });
}

/** True for the frame's note that pointing ended without a snapshot (Escape, or nothing could be drawn). */
export function isStimulusPickCancelled(data: unknown): boolean {
  return isRecord(data) && data.openinterviewer === 'stimulus-pick-cancelled';
}

/**
 * Renders observed stimulus milestone events as plain-fact lines for the
 * interviewer prompt, or returns `''` when no milestones were recorded.
 */
export function formatStimulusObservations(
  events: readonly StimulusMilestoneEvent[]
): string {
  if (events.length === 0) return '';

  const lines: string[] = [];

  for (const event of events) {
    if (!isStimulusMilestoneKind(event.kind) || typeof event.label !== 'string') {
      continue;
    }
    const label = normalizeInlineText(event.label, MAX_STIMULUS_LABEL_CHARS);
    if (label.length === 0) continue;

    const detail =
      typeof event.detail === 'string'
        ? normalizeInlineText(event.detail, MAX_STIMULUS_DETAIL_CHARS)
        : '';
    lines.push(`- (${event.kind}) ${label}${detail ? `: ${detail}` : ''}`);
  }

  if (lines.length === 0) return '';
  return ['STIMULUS OBSERVATIONS', ...lines].join('\n');
}
