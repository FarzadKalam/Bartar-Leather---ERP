/** Only the application message is public. Postgres details/hints can include full rows and IDs. */
const codeMessages: Record<string, string> = {
  PGRST202: 'روال این عملیات در پایگاه داده در دسترس نیست. مدیر سیستم نسخهٔ پایگاه و سرویس را بررسی کند.',
  PGRST116: 'برای این درخواست باید دقیقاً یک رکورد در دسترس باشد. فهرست را تازه کنید و انتخاب را بررسی کنید.',
  '42P01': 'جدول موردنیاز در پایگاه داده پیدا نشد. مدیر سیستم نصب به‌روزرسانی پایگاه را بررسی کند.',
  '42703': 'یکی از فیلدهای موردنیاز در پایگاه داده وجود ندارد. مدیر سیستم نسخهٔ پایگاه را بررسی کند.',
  '42883': 'تابع موردنیاز در پایگاه داده پیدا نشد. مدیر سیستم نسخهٔ پایگاه را بررسی کند.',
  '42501': 'حساب شما مجوز این عملیات را ندارد. دسترسی را با مدیر بررسی کنید.',
  '23502': 'یکی از فیلدهای اجباری خالی است. اطلاعات فرم را کامل کنید.',
  '23503': 'این عملیات با رکوردهای مرتبط سازگار نیست. فهرست را تازه کنید و ارتباط رکوردها را بررسی کنید.',
  '23505': 'مقدار تکراری است. پیش از ثبت دوباره، سوابق را بررسی کنید.',
  '23514': 'مقدار واردشده با محدودیت ثبت این رکورد سازگار نیست. مقادیر فرم را بررسی کنید.',
  '22P02': 'قالب یکی از مقادیر برای ثبت معتبر نیست. فیلدهای فرم را بررسی کنید.',
  '22003': 'یکی از اعداد خارج از محدودهٔ مجاز ثبت است. مقدار و واحد آن را بررسی کنید.',
  '40001': 'رکورد هم‌زمان تغییر کرده است. اطلاعات را تازه کنید و دوباره اقدام کنید.',
  '40P01': 'عملیات به‌دلیل تداخل دو درخواست هم‌زمان لغو شد. صفحه را تازه کنید و دوباره اقدام کنید.',
  '55P03': 'رکورد در حال استفاده است. کمی بعد دوباره اقدام کنید.',
  '57014': 'اجرای درخواست در پایگاه داده لغو شد. اطلاعات را تازه کنید و دوباره اقدام کنید.',
};
const authCodes = ['PGRST301', 'PGRST302', 'PGRST303', '28000', '28P01'];
const fieldLabels: Record<string, string> = {
  product_id: 'کالا', quantity: 'مقدار', unit: 'واحد', bundle_id: 'بسته',
  source_bundle_id: 'بستهٔ مبدأ', target_bundle_id: 'بستهٔ مقصد', shelf_id: 'قفسه',
  source_shelf_id: 'قفسهٔ مبدأ', target_shelf_id: 'قفسهٔ مقصد', production_order_id: 'سفارش تولید',
  destination_task_id: 'مرحلهٔ مقصد', source_task_id: 'مرحلهٔ مبدأ',
};

// Only explicit rejections let the worker edit a submission. Lost responses keep their request key.
export function operationRejected(code?: string) {
  return !!code && code !== 'PGRST116' && (code === 'P0001' || authCodes.includes(code) || Object.hasOwn(codeMessages, code));
}

const persianQuantity = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 20 });
export function displayQuantity(value: number) {
  return persianQuantity.format(value);
}

// Localize labelled amounts only. Product codes, receipt numbers and names (AS1, فوم 1.5 میل) are identifiers.
function applicationMessage(message: string) {
  const redacted = message.replace(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi,'…');
  if (!/[آ-غف-يپچژکگی]/.test(message) ||
    /[<>{}=]|:\/\/|\b(?:select|insert|update|delete|alter|drop|from|where|relation|column|table|constraint|function|sql|plpgsql|context)\b|authorization|bearer|password|secret|token|api[_-]?key|eyJ[\w-]+\.|[a-z0-9_-]{32,}/i.test(redacted)) return '';
  const amounts = /((?:نیاز|مقدار(?: واردشده)?|تعداد واردشده|آزاد|کسری|مانده(?:ٔ قابل دریافت|ٔ بستهٔ انتخابی)?|رزرو|در راه|دریافت‌شده|قبلاً مصرف شده|درخواست|برابر|» به|\.)\s+)(\d+)(?:\.(\d+))?(?=\s|[،؛)]|$)/g;
  // Keep decimal text exact, including database quantities beyond Number precision.
  return redacted.replace(amounts, (_, label, integer, fraction?: string) => {
    const decimal = fraction ? '٫' + fraction.replace(/\d/g, digit => displayQuantity(Number(digit))) : '';
    return label + persianQuantity.format(BigInt(integer)) + decimal;
  });
}

function describeError(code: string, message: string, status?: number) {
  if (authCodes.includes(code) || status === 401)
    return 'ورود شما تأیید نشد. دوباره وارد حساب شوید و وضعیت درخواست را بررسی کنید.';
  if (!code || code === 'P0001' || code === '42501' || code === '23514') {
    const safe = applicationMessage(message);
    if (safe) return safe;
  }
  if (status === 403) return codeMessages['42501'];
  if (code === '23502') {
    const column = /column "([a-z_]+)"/i.exec(message)?.[1];
    if (column && Object.hasOwn(fieldLabels, column)) return 'فیلد «' + fieldLabels[column] + '» الزامی است. آن را تکمیل کنید.';
  }
  if (code === '42703' && /\b(notes|stage_task_id)\b/.test(message))
    return 'ساختار پایگاه داده برای ثبت تحویل کامل نیست. مهاجرت تکمیلی حواله‌های تولید باید نصب شود.';
  if (Object.hasOwn(codeMessages, code)) return codeMessages[code];
  if (/^(08|PGRST00[0-3]|ETIMEDOUT|ECONN)/.test(code) || /failed to fetch|fetch failed|network\s*error|load failed|timed? ?out|aborterror/i.test(message) || status === 0)
    return 'پاسخ کامل از سرور دریافت نشد. اتصال را بررسی کنید و پیش از ثبت دوباره، وضعیت درخواست را ببینید.';
  if (code === 'P0001') return 'درخواست رد شد و توضیح قابل نمایش ندارد. اطلاعات را تازه کنید و در صورت تکرار با پشتیبانی تماس بگیرید.';
  const reference = /^(?:[0-9A-Z]{5}|PGRST[0-9]{3})$/.test(code) ? ' کد خطا ' + code + '.' : '';
  return 'علت خطا مشخص نشد.' + reference + ' وضعیت درخواست را بررسی کنید و در صورت تکرار پیام و زمان خطا را به پشتیبانی اطلاع دهید.';
}

class OperationError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

export function operationError(error: unknown, operation?: string) {
  if (error instanceof OperationError) return error;
  const source = error && typeof error === 'object' ? error as {code?: unknown; message?: unknown; status?: number} : {};
  const code = typeof source.code === 'string' ? source.code : undefined;
  const message = typeof error === 'string' ? error : typeof source.message === 'string' ? source.message : '';
  const description = describeError(code || '', message.trim(), source.status);
  return new OperationError(operation ? operation + ' — ' + description : description, code);
}
