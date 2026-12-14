/** A suggested form is not an inventory movement or a legacy signature record. */
export function handoverFormState(form: {
  persisted?: boolean;
  receiptId?: string;
  giverConfirmed?: boolean;
  receiverConfirmed?: boolean;
}) {
  return {
    legacy: !!form.persisted && !form.receiptId,
    received: !!form.persisted && (!!form.receiptId || !!form.receiverConfirmed),
    action: form.receiptId ? 'receipt' : form.persisted ? 'legacy' : 'draft',
  } as const;
}
