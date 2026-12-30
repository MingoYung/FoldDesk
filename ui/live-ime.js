import {validateControlText} from './live-input.js';

// Only direct mode clears the editor on each commit. During a WebView/IME
// resync the editor may still contain the previous comma, or the first code
// point may have been overwritten by it. Resolve only that specific conflict.
// Missing event data, paste, draft editing and actual punctuation are verbatim.
export function committedText(value,event) {
  const data=event?.data;
  if (event?.type!=='compositionend' && !['insertText','insertFromComposition','insertCompositionText'].includes(event?.inputType))
    return value;
  if (!/^[，,]/u.test(value) || typeof data!=='string' || !data ||
      /^[，,]/u.test(data) || data.includes('\u200b') || data===value) return value;
  const rest=value.slice(1);
  const first=data.codePointAt(0)>0xffff?2:1;
  return (rest===data || rest===data.slice(first)) ? data : value;
}

// The only editable remote range is the already sent ASCII prefix of this
// composition. Never compare against an earlier paragraph or retain it.
export function createDirectIme(sendText,backspace) {
  let prefix='',deleting=false;
  let lastAt=-Infinity,lastEvent='';
  function reset(){prefix='';deleting=false;}
  function update(value,final=false) {
    if (!final && !/^[\x20-\x7e]*$/.test(value)) return false;
    if (value && !validateControlText(value).ok) return false;
    if (!value && !deleting) return false;
    let n=0;
    while(n<prefix.length && n<value.length && prefix[n]===value[n])n++;
    if(prefix.length-n>64)return false;
    while(prefix.length>n) {
      if(!backspace())return false;
      prefix=prefix.slice(0,-1);
    }
    const extra=value.slice(n);
    if(extra && !sendText(extra))return false;
    prefix=value;
    deleting=false;
    return true;
  }
  function erase(event) {
    const now=performance.now();
    const duplicate=now-lastAt<55 && (
      (lastEvent==='keydown' && event.type==='beforeinput') ||
      (lastEvent!=='input' && event.type==='input'));
    if(event.cancelable) event.preventDefault();
    if(!duplicate) {
      lastAt=now;
      lastEvent=event.type;
      backspace();
    }else if(event.type==='input')lastEvent='input';
  }
  return {
    get pending(){return Boolean(prefix);},
    noteDelete(){if(prefix)deleting=true;},
    needsUpdate(value){return value!==prefix && Boolean(value||deleting);},
    update,reset,erase
  };
}
