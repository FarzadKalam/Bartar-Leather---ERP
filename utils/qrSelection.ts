/** Resolve only against the choices already authorized for this operation. */
export function resolveQrOption(scan:{raw:string;moduleId?:string;recordId?:string}, moduleId:string, options:{value:unknown;label?:unknown;disabled?:boolean;sourceDisabled?:boolean}[]):string {
 if(scan.moduleId&&scan.moduleId!==moduleId)throw new Error('نوع کد اسکن‌شده با این قسمت سازگار نیست.');
 const key=(scan.recordId||scan.raw).trim();
 const matches=options.filter(o=>String(o.value)===key||String(o.label||'').split(/[\s()—]+/).includes(key));
 if(matches.length!==1)throw new Error(matches.length?'کد مبهم است؛ گزینه را از فهرست انتخاب کنید.':'این کد در گزینه‌های مجاز این عملیات نیست.');
 if(matches[0].disabled||matches[0].sourceDisabled)throw new Error('این بسته قابل برداشت نیست. موجودی و تأیید دریافت را بررسی کنید.');
 return String(matches[0].value);
}
