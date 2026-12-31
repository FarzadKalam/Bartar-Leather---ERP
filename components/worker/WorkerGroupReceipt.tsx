import { useRef } from 'react';
import { lineQuality } from '../../utils/productionReceiptModel';
import { workerReceiptCommand } from '../../utils/workerPortal';
import type { ReceiptGroup } from '../../utils/workerReceiptGroups';
import type { WorkerGateway } from './WorkerPortalView';
import WorkerReceipt from './WorkerReceipt';

type Command = ReturnType<typeof workerReceiptCommand>;

/** Both entry points use one confirmation path. A network retry must keep every receipt key. */
export default function WorkerGroupReceipt({ group, gateway, online, canConfirm, onClose, onDone, backLabel }: {
  group: ReceiptGroup;
  gateway: WorkerGateway;
  online: boolean;
  canConfirm: boolean;
  onClose: () => void;
  onDone: (receiving: boolean) => void;
  backLabel?: string;
}) {
  const retry = useRef<{key: string; commands: Command[]} | null>(null);
  const submit = async (command: Command) => {
    if (retry.current?.key !== command.request_key) {
      const commands = group.receipts.flatMap(receipt => {
        const amounts = Object.fromEntries(receipt.lines.map(line => [line.id, command.quantities[line.id] || 0]));
        if (command.action === 'receive' && !Object.values(amounts).some(value => value > 0)) return [];
        return [workerReceiptCommand(receipt, amounts, crypto.randomUUID(), lineQuality(receipt.lines, command.quality))];
      });
      retry.current = {key: command.request_key, commands};
    }
    const {commands} = retry.current;
    if (!commands.length || commands.some(item => item.action !== command.action)) {
      throw new Error('وضعیت رسیدهای این گروه سازگار نیست. فهرست را تازه کنید.');
    }
    if (commands.length === 1) await gateway.submit(commands[0]);
    else if (gateway.submitBatch) await gateway.submitBatch(commands, command.action === 'receive' ? 'receive' : 'send');
    else throw new Error('تأیید گروهی در این نسخه در دسترس نیست.');
    onDone(command.action === 'receive');
  };
  return <WorkerReceipt receipts={group.receipts} supplyGateway={gateway.receiptSupply}
    receipt={{...group.first, lines: group.receipts.flatMap(r => r.lines)}} online={online}
    canConfirm={canConfirm} onSubmit={submit} onClose={onClose} backLabel={backLabel}/>;
}
