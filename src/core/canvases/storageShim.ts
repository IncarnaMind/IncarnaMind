import {
  CANVAS_STORAGE_EVENT,
  CANVAS_STORAGE_FLUSH_EVENT,
  CANVAS_STORAGE_LIMIT_CHARS,
  CANVAS_STORAGE_TAG,
} from "../../shared/canvases";

/** Escapes JSON for safe embedding inside an inline HTML `<script>` element. */
export function escapeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

const WS = /^[\t\n\f\r ]+/;
const COMMENT = /^<!--[\s\S]*?(?:-->|$)/;
const DOCTYPE = /^<!doctype\b[^>]*>/i;
const HTML_OPEN = /^<html(?:\s+(?:"[^"]*"|'[^']*'|[^>"'])*)?>/i;
const HEAD_OPEN = /^<head(?:\s+(?:"[^"]*"|'[^']*'|[^>"'])*)?>/i;

function skipTrivia(html: string, from: number): number {
  let at = from;
  for (;;) {
    const rest = html.slice(at);
    const ws = WS.exec(rest);
    if (ws) {
      at += ws[0].length;
      continue;
    }
    const comment = COMMENT.exec(rest);
    if (comment) {
      at += comment[0].length;
      continue;
    }
    return at;
  }
}

/**
 * Finds the earliest offset after any leading doctype, `<html>`, and `<head>` opening tags so an
 * injected `<script>` runs before the page's first script without pushing the document into quirks
 * mode.
 */
export function storageScriptOffset(html: string): number {
  let at = html.startsWith("\uFEFF") ? 1 : 0;
  at = skipTrivia(html, at);
  const doctype = DOCTYPE.exec(html.slice(at));
  if (doctype) at += doctype[0].length;
  const afterDoctype = at;

  const afterHtmlCheck = skipTrivia(html, at);
  const htmlTag = HTML_OPEN.exec(html.slice(afterHtmlCheck));
  if (htmlTag) at = afterHtmlCheck + htmlTag[0].length;

  const afterHeadCheck = skipTrivia(html, at);
  const headTag = HEAD_OPEN.exec(html.slice(afterHeadCheck));
  if (headTag) at = afterHeadCheck + headTag[0].length;

  return Math.max(afterDoctype, at);
}

/**
 * Builds the inline script that defines `window.localStorage` and `window.sessionStorage` on an
 * opaque-origin sandboxed Canvas before any script on the page runs, then removes itself from the
 * DOM.
 */
export function canvasStorageScript(
  initial: readonly [string, string][],
  writable: boolean,
): string {
  const payload = escapeInlineJson(initial);
  const eventName = escapeInlineJson(CANVAS_STORAGE_EVENT);
  const flushEventName = escapeInlineJson(CANVAS_STORAGE_FLUSH_EVENT);
  const tagName = escapeInlineJson(CANVAS_STORAGE_TAG);
  return (
    `<script>(function(){` +
    `var LIMIT=${CANVAS_STORAGE_LIMIT_CHARS};` +
    `var WRITABLE=${writable ? "true" : "false"};` +
    `var EVENT=${eventName};` +
    `var FLUSH=${flushEventName};` +
    `var TAG=${tagName};` +
    `var MapCtor=Map,ErrorCtor=Error,DOMExc=typeof DOMException==="function"?DOMException:null;` +
    `var stringify=JSON.stringify,EventCtor=Event,doc=document,win=window;` +
    `var createEl=doc.createElement.bind(doc),dispatch=EventTarget.prototype.dispatchEvent;` +
    `var append=Node.prototype.appendChild,remove=Element.prototype.remove;` +
    `var queue=typeof queueMicrotask==="function"?queueMicrotask:function(fn){Promise.resolve().then(fn);};` +
    `var pendingClear=false,pending=new MapCtor(),scheduled=false;` +
    `function flush(){` +
    `scheduled=false;` +
    `if(!WRITABLE||(!pendingClear&&pending.size===0))return;` +
    `var changes=[];pending.forEach(function(v,k){changes.push([k,v]);});` +
    `var clear=pendingClear;pendingClear=false;pending.clear();` +
    `var root=doc.head||doc.documentElement;if(!root)return;` +
    `var el=createEl(TAG);el.style.display="none";` +
    `el.textContent=stringify({kind:"storage",clear:clear,changes:changes});` +
    `append.call(root,el);` +
    `try{dispatch.call(el,new EventCtor(EVENT,{bubbles:true}));}finally{remove.call(el);}` +
    `}` +
    `function schedule(){if(!scheduled){scheduled=true;queue(flush);}}` +
    `function quotaError(){` +
    `if(DOMExc){try{return new DOMExc("The quota has been exceeded.","QuotaExceededError");}catch(_e){}}` +
    `var e=new ErrorCtor("The quota has been exceeded.");e.name="QuotaExceededError";return e;` +
    `}` +
    `function makeStorage(seed,persist){` +
    `var store=new MapCtor(),total=0;` +
    `for(var i=0;i<seed.length;i++){` +
    `var k=String(seed[i][0]),v=String(seed[i][1]);` +
    `var prev=store.get(k);` +
    `var add=prev===undefined?k.length+v.length:v.length-prev.length;` +
    `if(total+add>LIMIT)continue;` +
    `store.set(k,v);total+=add;` +
    `}` +
    `function getItem(key){if(arguments.length<1)throw new TypeError("1 argument required");var k=String(key);return store.has(k)?store.get(k):null;}` +
    `function setItem(key,value){` +
    `if(arguments.length<2)throw new TypeError("2 arguments required");` +
    `var k=String(key),v=String(value),prev=store.get(k);` +
    `var add=prev===undefined?k.length+v.length:v.length-prev.length;` +
    `if(total+add>LIMIT)throw quotaError();` +
    `store.set(k,v);total+=add;` +
    `if(persist&&WRITABLE&&prev!==v){pending.set(k,v);schedule();}` +
    `}` +
    `function removeItem(key){` +
    `if(arguments.length<1)throw new TypeError("1 argument required");` +
    `var k=String(key),prev=store.get(k);` +
    `if(prev===undefined)return;` +
    `store.delete(k);total-=k.length+prev.length;` +
    `if(persist&&WRITABLE){if(pendingClear)pending.delete(k);else pending.set(k,null);schedule();}` +
    `}` +
    `function clear(){` +
    `store.clear();total=0;` +
    `if(persist&&WRITABLE){pendingClear=true;pending.clear();schedule();}` +
    `}` +
    `function key(index){` +
    `if(arguments.length<1)throw new TypeError("1 argument required");` +
    `var n=Number(index)>>>0;if(n>=store.size)return null;` +
    `var i=0;for(var it=store.keys(),step=it.next();!step.done;step=it.next()){if(i===n)return step.value;i++;}` +
    `return null;` +
    `}` +
    `var methods={getItem:getItem,setItem:setItem,removeItem:removeItem,clear:clear,key:key};` +
    `var proto=typeof Storage==="function"?Storage.prototype:Object.prototype;` +
    `var target=Object.create(proto);` +
    `return new Proxy(target,{` +
    `get:function(t,p,r){` +
    `if(typeof p==="symbol")return Reflect.get(t,p,r);` +
    `if(p==="length")return store.size;` +
    `if(Object.prototype.hasOwnProperty.call(methods,p))return methods[p];` +
    `if(store.has(p))return store.get(p);` +
    `if(p in Object.prototype)return Reflect.get(Object.prototype,p,r);` +
    `return undefined;` +
    `},` +
    `set:function(t,p,v){` +
    `if(typeof p==="symbol")return Reflect.set(t,p,v);` +
    `if(p==="length"||Object.prototype.hasOwnProperty.call(methods,p))return true;` +
    `setItem(p,v);return true;` +
    `},` +
    `deleteProperty:function(t,p){` +
    `if(typeof p==="symbol")return Reflect.deleteProperty(t,p);` +
    `removeItem(p);return true;` +
    `},` +
    `has:function(_t,p){` +
    `if(typeof p!=="string")return false;` +
    `return store.has(p)||p==="length"||Object.prototype.hasOwnProperty.call(methods,p)||(p in Object.prototype);` +
    `},` +
    `ownKeys:function(){var ks=[];store.forEach(function(_v,k){ks.push(k);});return ks;},` +
    `getOwnPropertyDescriptor:function(_t,p){` +
    `if(typeof p==="string"&&store.has(p))return{value:store.get(p),writable:true,enumerable:true,configurable:true};` +
    `return undefined;` +
    `},` +
    `defineProperty:function(_t,p,d){` +
    `if(typeof p==="string"&&d&&"value" in d){setItem(p,d.value);return true;}` +
    `return false;` +
    `}` +
    `});` +
    `}` +
    `var ls=makeStorage(${payload},true),ss=makeStorage([],false);` +
    `Object.defineProperty(win,"localStorage",{value:ls,configurable:true,enumerable:true});` +
    `Object.defineProperty(win,"sessionStorage",{value:ss,configurable:true,enumerable:true});` +
    `if(WRITABLE){` +
    `win.addEventListener(FLUSH,flush,true);` +
    `win.addEventListener("pagehide",flush,true);` +
    `win.addEventListener("beforeunload",flush,true);` +
    `win.addEventListener("blur",flush,true);` +
    `doc.addEventListener("visibilitychange",function(){if(doc.visibilityState==="hidden")flush();},true);` +
    `}` +
    `if(doc.currentScript)remove.call(doc.currentScript);` +
    `})();</script>`
  );
}

/** Inserts the Canvas storage shim into `html`, preserving any leading doctype. */
export function withCanvasStorage(
  html: string,
  initial: readonly [string, string][],
  writable: boolean,
): string {
  const offset = storageScriptOffset(html);
  return `${html.slice(0, offset)}${canvasStorageScript(initial, writable)}${html.slice(offset)}`;
}
