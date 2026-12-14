import { Button, Input, InputNumber, Select } from 'antd';
import type { CuttingConsumption } from '../../utils/cuttingConsumption';

export default function CuttingPatternEditor({value,onChange,disabled,materials=[],defaultGroup,pieces=[]}:{value:CuttingConsumption;onChange:(v:CuttingConsumption)=>void;disabled:boolean;materials?:{value:string;label:string}[];defaultGroup?:string;pieces?:{value:string;label:string;group:string}[]}) {
  return <div className="space-y-3 border rounded p-3">
    <strong>الگوهای برش اول — ابعاد به میلی‌متر، تعداد برای یک محصول</strong>
    <p>مصرف چرم خام = مساحت الگوهای تولیدشده × (۱ + درصد پرت ÷ ۱۰۰). تأیید ارسال برش، چرم را به قطعات در جریان تولید تبدیل می‌کند.</p>
    <div className="flex gap-3 flex-wrap">
      <label>پرت چرم (%)<InputNumber disabled={disabled} min={0} value={value.wastePercent} onChange={v=>onChange({...value,basis:'patterns',wastePercent:Number(v)})}/></label>
    </div>
    {value.patterns.map((p,i)=><div key={i} className="grid grid-cols-5 gap-2">
      <label>کد<Input disabled={disabled} value={p.code} onChange={e=>onChange({...value,patterns:value.patterns.map((x,j)=>j===i?{...x,code:e.target.value}:x)})}/></label>
      <label className="col-span-5">چرم این الگو<Select className="w-full" disabled={disabled} value={p.materialGroup || defaultGroup} options={materials} onChange={v=>onChange({...value,patterns:value.patterns.map((x,j)=>j===i?{...x,materialGroup:v,outputPieces:[]}:x)})}/></label>
      <label className="col-span-5">قطعات حاصل از این الگو (اختیاری، چندانتخابی)<Select mode="multiple" className="w-full" disabled={disabled} value={p.outputPieces || []} options={pieces.filter(x=>x.group===(p.materialGroup || defaultGroup))} placeholder="قطعات را مشخص کنید؛ بدون الزام تبدیل یک‌به‌یک" onChange={v=>onChange({...value,patterns:value.patterns.map((x,j)=>j===i?{...x,outputPieces:v}:x)})}/></label>
      {(['lengthMm','widthMm','count'] as const).map((field,j)=><label key={field}>{['طول','عرض','تعداد'][j]}<InputNumber className="w-full" disabled={disabled} min={0} precision={field==='count'?0:undefined} value={p[field]} onChange={v=>onChange({...value,patterns:value.patterns.map((x,k)=>k===i?{...x,[field]:Number(v)}:x)})}/></label>)}
      <Button disabled={disabled} onClick={()=>onChange({...value,patterns:value.patterns.filter((_,j)=>j!==i)})}>حذف</Button>
    </div>)}
    <Button disabled={disabled} onClick={()=>onChange({...value,patterns:[...value.patterns,{code:'',lengthMm:0,widthMm:0,count:1}]})}>افزودن الگو</Button>
    <p>این تنظیم برای سفارش‌های جدید استفاده می‌شود؛ مقدار دریافت واقعی هر نوبت جداگانه تأیید می‌شود.</p>
  </div>;
}
