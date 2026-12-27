'use client';
import React from 'react';
import { useMoney, useT } from '../AppShell';

type CardBill = { previousDue: number; spending: number; cashAdvance: number; installmentDue: number };

/** Isi tagihan kartu, satu baris per bagian. Hanya bagian yang bernilai yang disebut. */
export function CardBillParts({ card, hidden = false }: { card: CardBill; hidden?: boolean }) {
  const t = useT();
  const money = useMoney();
  const parts: Array<[string, number]> = [
    ['home.cardBillPrevious', card.previousDue],
    ['home.cardBillSpending', card.spending],
    ['home.cardBillCashAdvance', card.cashAdvance],
    ['home.cardBillInstallments', card.installmentDue],
  ];
  return (
    <>
      {parts.filter(([, amount]) => amount > 0).map(([label, amount]) => (
        <small className="kv" key={label}>
          <i>{t(label)}</i>
          <em>{hidden ? '••••' : money.fmtCompact(amount)}</em>
        </small>
      ))}
    </>
  );
}
