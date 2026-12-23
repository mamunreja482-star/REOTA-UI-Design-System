import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X } from 'lucide-react';
import { Button } from '../../components/Button';
import { PrintDocumentFooter, ShopLogoContainer } from '../../components/PrintLayout';
import { PaymentQrBox } from '../../components/PaymentQrBox';
import { useThermalPrint } from '../../hooks/useThermalPrint';
import { THERMAL_RECEIPT_COMPANY } from '../../components/print/ThermalReceipt58';
import { useCompanyBranding } from '../../services/companyBranding';
import { CscReceiptPayload } from '../../services/cscApi';
import { formatAmountInWordsINR, formatDateIST, formatINR } from '../../services/formatters';
import { triggerIsolatedA4Print } from '../../services/printAcknowledgement';

interface CscReceiptPrintModalProps {
  isOpen: boolean;
  receiptPayload: CscReceiptPayload | null;
  onClose: () => void;
}

export const CscReceiptPrintModal: React.FC<CscReceiptPrintModalProps> = ({
  isOpen,
  receiptPayload,
  onClose,
}) => {
  const { companyProfile, printSettings, paymentQrSettings } = useCompanyBranding();
  const [printing, setPrinting] = useState(false);
  const { printThermalReceipt } = useThermalPrint();
  const [printFallbackMsg, setPrintFallbackMsg] = useState<string | null>(null);

  useEffect(() => {
    setPrintFallbackMsg(null);
  }, [isOpen, receiptPayload?.receipt?.receiptNumber]);

  const handlePrintReceipt = useCallback(async () => {
    if (printing) return;
    setPrinting(true);
    setPrintFallbackMsg(null);
    try {
      await triggerIsolatedA4Print({
        containerId: 'print-csc-receipt',
        bodyClass: 'mun-printing-csc-receipt',
        onBlockedOrError: ({ message }) => {
          setPrintFallbackMsg(message);
        },
        onAfterPrint: () => {
          setPrinting(false);
        },
      });
    } finally {
      setPrinting(false);
    }
  }, [printing]);

  const handleHoinReceiptPrint = useCallback(async () => {
    if (printing || !receiptPayload) return;
    setPrinting(true);
    setPrintFallbackMsg(null);
    const { receipt, orderSummary } = receiptPayload;
    const totalAmount = Number(orderSummary.totalAmount || 0);
    const discountAmount = Number(orderSummary.discountAmount || 0);
    const balanceDue = Number(orderSummary.remainingDue || 0);
    const paidAmount = Number(orderSummary.paidAmount ?? receipt.amount ?? 0);
    const docId = receipt.receiptNumber || orderSummary.invoiceNo || orderSummary.orderId;
    try {
      await printThermalReceipt(
        {
          type: 'INVOICE',
          header: {
            logoUrl: companyProfile.logoUrl,
            name: THERMAL_RECEIPT_COMPANY.name,
            address: THERMAL_RECEIPT_COMPANY.address,
            phone: THERMAL_RECEIPT_COMPANY.phone,
          },
          docTitle: 'SERVICE INVOICE',
          id: docId,
          receiptNo: receipt.receiptNumber || undefined,
          date: receipt.paymentDate,
          status: balanceDue <= 0 ? 'PAID' : paidAmount > 0 ? 'PARTIAL / DUE' : 'DUE',
          customer: {
            name: orderSummary.customerName,
            mobile: orderSummary.mobile || undefined,
            referenceNo: orderSummary.orderId || undefined,
          },
          items: orderSummary.items.map((item) => ({
            name: item.name,
            qty: Math.max(1, Number(item.qty || 1)),
            rate:
              Math.max(1, Number(item.qty || 1)) > 0
                ? Number(item.total || 0) / Math.max(1, Number(item.qty || 1))
                : Number(item.total || 0),
          })),
          totals: {
            subtotal: Number(orderSummary.subtotalAmount ?? totalAmount + discountAmount),
            discount: discountAmount,
            netPayable: totalAmount,
            paid: paidAmount,
            balanceDue,
            paymentMode: receipt.paymentMethod || 'Cash',
          },
          qrValue: docId,
          staffId: receipt.operatorId || receipt.operatorName || 'Counter',
          issuedDate: receipt.paymentDate,
        },
        {
          onBlockedOrError: ({ message }) => {
            setPrintFallbackMsg(message);
          },
          onAfterPrint: () => {
            setPrinting(false);
          },
        }
      );
    } finally {
      setPrinting(false);
    }
  }, [companyProfile.logoUrl, printThermalReceipt, printing, receiptPayload]);

  if (!isOpen || !receiptPayload) return null;

  const { receipt, center, orderSummary } = receiptPayload;
  const effectiveLogoUrl = companyProfile.logoUrl;
  const isZeroAdvanceInvoice = receipt.amount === 0;
  const locationParts = [
    orderSummary.address,
    orderSummary.country && (!orderSummary.address || !orderSummary.address.toLowerCase().includes(orderSummary.country.toLowerCase()))
      ? orderSummary.country
      : '',
    orderSummary.pinCode ? `PIN: ${orderSummary.pinCode}` : '',
  ].filter(Boolean);

  const receiptSheetContent = (
    <div className="mun-print-sheet border-2 border-neutral-950 rounded p-6 space-y-5 bg-white text-neutral-950 text-xs">
      {/* Header with Logo */}
      <div className="flex items-start justify-between gap-4 border-b-2 border-[#0B132B] pb-4">
        <div className="flex items-center gap-3">
          <ShopLogoContainer logoUrl={effectiveLogoUrl} alt={center.name || companyProfile.companyName} />
          <div>
            <div className="text-lg font-bold tracking-tight text-[#0B132B] uppercase">
              {center.name || companyProfile.companyName}
            </div>
            <div className="text-[11px] text-neutral-600">{center.address}</div>
            <div className="text-[11px] text-neutral-600 font-mono mt-0.5">
              Tel: {center.mobile} · {center.email}
              {center.website ? ` · ${center.website}` : ''}
            </div>
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#0B132B]">
            {isZeroAdvanceInvoice ? 'Official PVC Invoice & Acknowledgement' : 'Official Payment Receipt'}
          </div>
          <div className="text-sm font-bold font-mono text-[#0B132B] mt-0.5">
            {receipt.receiptNumber}
          </div>
          {receipt.reprintCount > 1 && (
            <div className="mt-1 inline-block px-2 py-0.5 border border-neutral-400 text-[10px] font-mono font-semibold text-neutral-700 rounded">
              REPRINT #{receipt.reprintCount}
            </div>
          )}
        </div>
      </div>

      {/* Order & Customer Metadata */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[#F4F6FA] border border-slate-200 rounded p-3">
        <div>
          <div className="text-[10px] uppercase text-neutral-500">Order / Filing No</div>
          <div className="font-mono font-semibold text-[#0B132B] mt-0.5">
            {orderSummary.orderId}
          </div>
          {(orderSummary.invoiceNo || receiptPayload.invoiceNo) && (
            <div className="text-[10px] font-mono text-neutral-600 mt-0.5">
              Invoice: {orderSummary.invoiceNo || receiptPayload.invoiceNo}
            </div>
          )}
          {(orderSummary.parentApplicationNo || receiptPayload.parentApplicationNo) && (
            <div className="text-[10px] font-mono text-neutral-600 mt-0.5">
              App: {orderSummary.parentApplicationNo || receiptPayload.parentApplicationNo}
            </div>
          )}
        </div>
        <div>
          <div className="text-[10px] uppercase text-neutral-500">Customer / Party Name</div>
          <div className="font-semibold text-[#0B132B] mt-0.5">
            {orderSummary.customerName}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase text-neutral-500">Mobile</div>
          <div className="font-mono text-neutral-900 mt-0.5">{orderSummary.mobile || '—'}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase text-neutral-500">
            {isZeroAdvanceInvoice ? 'Invoice Date' : 'Payment Date'}
          </div>
          <div className="font-mono text-neutral-900 mt-0.5">
            {formatDateIST(receipt.paymentDate)}
          </div>
        </div>
        {locationParts.length > 0 && (
          <div className="col-span-2 sm:col-span-3">
            <div className="text-[10px] uppercase text-neutral-500">Address / Region</div>
            <div className="text-neutral-900 mt-0.5">{locationParts.join(' · ')}</div>
          </div>
        )}
        {orderSummary.gstNumber && (
          <div>
            <div className="text-[10px] uppercase text-neutral-500">GSTIN</div>
            <div className="font-mono text-neutral-900 mt-0.5">{orderSummary.gstNumber}</div>
          </div>
        )}
      </div>

      {/* Line Items Table */}
      <table className="w-full border-collapse border border-slate-200 text-left">
        <thead>
          <tr className="bg-neutral-100 border-b border-slate-200 text-[11px] font-semibold text-neutral-700">
            <th className="px-3 py-2">Service / Item</th>
            <th className="px-3 py-2 text-right">Qty</th>
            <th className="px-3 py-2 text-right">Service Charge</th>
            <th className="px-3 py-2 text-right">Govt Fee</th>
            <th className="px-3 py-2 text-right">Line Total</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-neutral-200">
          {orderSummary.items.map((item, idx) => (
            <tr key={idx}>
              <td className="px-3 py-2 font-medium text-neutral-900">{item.name}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{item.qty}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">
                {formatINR(item.serviceCharge)}
              </td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">
                {formatINR(item.govtFee)}
              </td>
              <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                {formatINR(item.total)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* Payment Totals & Operator */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 print-avoid-break">
        <div className="space-y-1.5 text-[11px] text-neutral-700">
          <div>
            <span className="font-semibold">Payment Type:</span> {receipt.paymentType}
          </div>
          <div>
            <span className="font-semibold">Payment Method:</span> {receipt.paymentMethod}
            {receipt.paymentReference ? ` (Ref: ${receipt.paymentReference})` : ''}
          </div>
          <div>
            <span className="font-semibold">Operator:</span> {receipt.operatorName} (
            <span className="font-mono">{receipt.operatorId}</span>)
          </div>
          <div>
            <span className="font-semibold">Remarks:</span> {receipt.remarks || '—'}
          </div>
          <div className="pt-1 text-neutral-900">
            <span className="font-semibold">
              {isZeroAdvanceInvoice ? 'Invoice Amount in Words:' : 'Receipt Amount in Words:'}
            </span>{' '}
            {formatAmountInWordsINR(isZeroAdvanceInvoice ? orderSummary.totalAmount : receipt.amount)}
          </div>
        </div>

        <div className="border border-slate-200 rounded p-3 bg-[#F4F6FA] space-y-1.5 font-mono tabular-nums">
          {(orderSummary.discountAmount ?? 0) > 0 && (
            <>
              <div className="flex justify-between">
                <span className="text-neutral-600">Subtotal</span>
                <span className="font-semibold">
                  {formatINR(orderSummary.subtotalAmount ?? orderSummary.totalAmount + (orderSummary.discountAmount ?? 0))}
                </span>
              </div>
              <div className="flex justify-between text-rose-700">
                <span>
                  Discount
                  {orderSummary.discountType === 'PERCENT' && orderSummary.discountValue
                    ? ` (${orderSummary.discountValue}%)`
                    : ''}
                  {orderSummary.discountReason ? ` · ${orderSummary.discountReason}` : ''}
                </span>
                <span className="font-semibold">-{formatINR(orderSummary.discountAmount ?? 0)}</span>
              </div>
            </>
          )}
          <div className="flex justify-between">
            <span className="text-neutral-600">Net Payable Total</span>
            <span className="font-semibold">{formatINR(orderSummary.totalAmount)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-neutral-600">This Receipt Paid</span>
            <span className="font-bold text-emerald-700">{formatINR(receipt.amount)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-neutral-600">Cumulative Paid</span>
            <span className="font-semibold">{formatINR(orderSummary.paidAmount)}</span>
          </div>
          <div className="flex justify-between border-t border-slate-300 pt-1.5 text-sm">
            <span className="font-semibold">Remaining Due</span>
            <span
              className={`font-bold ${
                orderSummary.remainingDue > 0 ? 'text-amber-700' : 'text-emerald-700'
              }`}
            >
              {formatINR(orderSummary.remainingDue)}
            </span>
          </div>
          <PaymentQrBox
            settings={paymentQrSettings}
            context={isZeroAdvanceInvoice ? 'invoice' : 'receipt'}
            balanceDue={orderSummary.remainingDue}
            totalFee={orderSummary.totalAmount}
            receiptAmount={receipt.amount}
            referenceNo={receipt.receiptNumber || orderSummary.orderId}
            customerName={orderSummary.customerName}
            compact
          />
        </div>
      </div>

      <PrintDocumentFooter
        company={companyProfile}
        printSettings={printSettings}
        disclaimer="Note: Service center facilitates application drafting & portal submission. Official approvals, refunds, or entitlements depend solely on the concerned authority."
        generatedBy={receipt.operatorId}
      />
    </div>
  );

  const modalContent = (
    <div
      className="mun-print-modal-backdrop fixed inset-0 z-50 bg-neutral-950/60 flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={isZeroAdvanceInvoice ? 'Printable A4 PVC Invoice' : 'Printable A4 Payment Receipt'}
    >
      <div className="mun-print-modal-card bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg max-w-3xl w-full shadow-2xl overflow-hidden my-auto">
        <div className="no-print px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-[#F4F6FA] dark:bg-[#070D1F]">
          <div>
            <h3 className="text-sm font-semibold text-[#0B132B] dark:text-white">
              {isZeroAdvanceInvoice ? 'A4 PVC Invoice & Acknowledgement Preview' : 'A4 Payment Receipt Preview'}
            </h3>
            <p className="text-xs text-neutral-500 font-mono">
              {receipt.receiptNumber} · Reprints: {receipt.reprintCount}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={printing}
              onClick={() => void handleHoinReceiptPrint()}
              icon={<Printer className="h-3.5 w-3.5" />}
            >
              Print HOIN 58mm Receipt
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={printing}
              disabled={printing}
              onClick={() => void handlePrintReceipt()}
              icon={<Printer className="h-3.5 w-3.5" />}
            >
              {isZeroAdvanceInvoice ? 'Print A4 Invoice' : 'Print A4 Receipt'}
            </Button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close receipt preview"
              className="p-1.5 rounded hover:bg-neutral-200 dark:hover:bg-neutral-800 text-neutral-500 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {printFallbackMsg && (
          <div
            role="status"
            className="no-print mx-5 mt-3 px-3 py-2 rounded border border-amber-300 bg-amber-50 text-amber-900 text-xs"
          >
            {printFallbackMsg}
          </div>
        )}

        {/* Printable A4 Sheet */}
        <div className="mun-print-sheet-container p-6 sm:p-8 bg-white text-neutral-950 print:p-0 text-xs">
          {receiptSheetContent}
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return (
      <>
        {createPortal(modalContent, document.body)}
        {createPortal(
          <div id="print-csc-receipt" aria-hidden="true">
            {receiptSheetContent}
          </div>,
          document.body
        )}
      </>
    );
  }
  return modalContent;
};
