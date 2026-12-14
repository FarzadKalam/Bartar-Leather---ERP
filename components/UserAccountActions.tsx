import { useState } from 'react';
import { Button, Form, Input, Modal, message } from 'antd';
import { supabase } from '../supabaseClient';

export default function UserAccountActions({ user, currentUserId, onChanged }: {
  user: { id: string; full_name?: string }; currentUserId: string | null; onChanged: () => void;
}) {
  const [action, setAction] = useState<'archive' | 'password' | null>(null);
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm();
  const close = () => { if (!busy) { setAction(null); form.resetFields(); } };
  const submit = async () => {
    const values = action === 'password' ? await form.validateFields().catch(() => null) : {};
    if (!values || !action || busy) return;
    setBusy(true);
    try {
      const { error } = await supabase.rpc('manage_user_account', {
        p_target: user.id, p_action: action, p_password: action === 'password' ? values.password : null,
      });
      if (error) throw error;
      message.success(action === 'archive' ? 'دسترسی کاربر قطع شد؛ سوابق او حفظ شد' : 'رمز جدید ثبت شد');
      setAction(null); form.resetFields(); onChanged();
      if (user.id === currentUserId) { await supabase.auth.signOut(); window.location.assign('/login'); }
    } catch (error: any) { message.error(error?.message || 'ثبت عملیات ناموفق بود'); }
    finally { setBusy(false); }
  };
  return <>
    <Button size="small" onClick={() => setAction('password')}>تغییر رمز</Button>
    <Button size="small" danger disabled={user.id === currentUserId} onClick={() => setAction('archive')}>حذف کاربر</Button>
    <Modal title={`${action === 'archive' ? 'حذف با حفظ سوابق' : 'تغییر رمز'}: ${user.full_name || 'کاربر'}`}
      open={action !== null} onCancel={close} onOk={() => void submit()} confirmLoading={busy}
      closable={!busy} maskClosable={!busy} cancelButtonProps={{ disabled: busy }}
      okText={action === 'archive' ? 'حذف با حفظ سوابق' : 'ثبت رمز جدید'} cancelText="انصراف">
      {action === 'archive' ? <p>ورود کاربر مسدود و از فهرست مدیریت کاربران حذف می‌شود. نام، تحویل‌ها، تولید و اجرت‌های قبلی او باقی می‌ماند.</p> :
        <Form form={form} layout="vertical">
          <Form.Item name="password" label="رمز جدید" rules={[{ required: true, min: 8, message: 'حداقل ۸ کاراکتر وارد کنید' }]}>
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Form.Item name="confirm" label="تکرار رمز جدید" dependencies={['password']} rules={[
            { required: true, message: 'تکرار رمز را وارد کنید' },
            ({ getFieldValue }) => ({ validator: (_, value) => value === getFieldValue('password') ? Promise.resolve() : Promise.reject(new Error('رمزها یکسان نیستند')) }),
          ]}><Input.Password autoComplete="new-password" /></Form.Item>
          <p>این عملیات به ارسال ایمیل نیاز ندارد. نشست‌های قابل تمدید قبلی کاربر باطل می‌شوند.</p>
        </Form>}
    </Modal>
  </>;
}
