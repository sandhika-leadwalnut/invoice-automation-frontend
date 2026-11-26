import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { AlertCircle, Clock, ChevronRight, Filter, FileText, Trash2, Check, X, Download } from 'lucide-react';

const STATUS_TABS = [
    { key: 'all', label: 'All', dot: 'bg-slate-400' },
    { key: 'pending', label: 'Pending', dot: 'bg-yellow-400' },
    { key: 'duplicate', label: 'Duplicate', dot: 'bg-amber-500' },
    { key: 'edited', label: 'Edited', dot: 'bg-blue-400' },
    { key: 'accepted', label: 'Accepted', dot: 'bg-green-400' },
    { key: 'paid', label: 'Paid', dot: 'bg-emerald-500' },
    { key: 'rejected', label: 'Rejected', dot: 'bg-red-400' },
];

// Duplicates sort near the top because they are the only status waiting on a
// decision that nothing else in the queue can proceed without.
const STATUS_ORDER = { pending: 1, duplicate: 2, edited: 3, accepted: 4, paid: 5, rejected: 6 };

// These already have a bill in Zoho Books, so deleting them here would leave
// the portal and the books disagreeing with no way to spot it.
const ZOHO_SYNCED = new Set(['accepted', 'paid']);

const DAY_MS = 24 * 60 * 60 * 1000;

const dateOnly = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());

/**
 * What to show in the Expected Payment column.
 *
 * The date is set when an invoice is accepted, from its own invoice date plus
 * the vendor's credit period. A blank on an accepted invoice therefore means
 * that vendor has no credit period on record - a setting to fix, not a bug - so
 * it says so rather than showing an empty cell.
 */
function describeDueDate(invoice) {
    const raw = invoice.expected_payment_date;

    if (!raw) {
        if (!ZOHO_SYNCED.has(invoice.status)) return { text: '—', tone: 'muted' };
        // Invoices accepted before the payload was retained had their invoice
        // date deleted, so no due date can ever be derived for them. Those are
        // history, not a missing setting - don't flag them as something to fix.
        if (!invoice.invoice_date) return { text: '—', tone: 'muted' };
        return { text: '—', sub: 'No credit period set', tone: 'warn' };
    }

    const due = new Date(raw);
    if (Number.isNaN(due.getTime())) return { text: '—', tone: 'muted' };

    const text = due.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    if (invoice.status === 'paid') return { text, tone: 'plain' };

    const days = Math.round((dateOnly(due) - dateOnly(new Date())) / DAY_MS);
    if (days < 0) return { text, sub: `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} overdue`, tone: 'danger' };
    if (days === 0) return { text, sub: 'Due today', tone: 'danger' };
    if (days <= 7) return { text, sub: `In ${days} day${days === 1 ? '' : 's'}`, tone: 'warn' };
    return { text, tone: 'plain' };
}

// "Oct 29, 12:23" in the viewer's own timezone, matching the badge on the
// reimbursement dashboard so the two systems read the same.
const formatScheduled = (value) => {
    const when = new Date(value);
    if (Number.isNaN(when.getTime())) return '';
    const date = when.toLocaleDateString('en-US', { month: 'short', day: '2-digit' });
    const time = when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return `${date}, ${time}`;
};

// dd/mm/yyyy from the server -> yyyy-mm-dd for <input type="date">.
const toDateInput = (ddmmyyyy) => {
    const parts = String(ddmmyyyy || '').split('/');
    if (parts.length !== 3) return new Date().toISOString().split('T')[0];
    const [d, m, y] = parts;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
};

const DUE_TONE = {
    danger: { text: 'text-red-700 font-semibold', sub: 'text-red-600 bg-red-50 border-red-100' },
    warn: { text: 'text-amber-800 font-semibold', sub: 'text-amber-700 bg-amber-50 border-amber-200' },
    plain: { text: 'text-slate-700 font-medium', sub: '' },
    muted: { text: 'text-slate-300', sub: '' },
};

export default function Dashboard() {
    const [invoices, setInvoices] = useState([]);
    const [loading, setLoading] = useState(true);
    const [dateFilter, setDateFilter] = useState('all');
    const [customStartDate, setCustomStartDate] = useState('');
    const [customEndDate, setCustomEndDate] = useState('');
    const [statusFilter, setStatusFilter] = useState('all');
    const [selected, setSelected] = useState(() => new Set());
    const [bulkBusy, setBulkBusy] = useState(false);
    // Set after a payment sheet downloads, to offer marking those rows paid.
    // Null means no prompt is open and nothing is pending.
    const [paidPrompt, setPaidPrompt] = useState(null);
    const selectAllRef = useRef(null);
    const navigate = useNavigate();

    useEffect(() => {
        fetchInvoices();
    }, []);

    // Selecting rows then changing what's on screen is a classic way to delete
    // something you couldn't see, so the selection resets whenever filters move.
    useEffect(() => {
        setSelected(new Set());
    }, [statusFilter, dateFilter, customStartDate, customEndDate]);

    const fetchInvoices = async () => {
        try {
            const response = await axios.get(`${import.meta.env.VITE_BACKEND_URL}/verification/invoices/all`);
            setInvoices(response.data);
        } catch (error) {
            console.error('Error fetching invoices:', error);
        } finally {
            setLoading(false);
        }
    };

    const handleDelete = async (e, id) => {
        e.stopPropagation();
        if (!window.confirm("Are you sure you want to delete this invoice?")) return;

        try {
            await axios.delete(`${import.meta.env.VITE_BACKEND_URL}/verification/invoice/${id}`);
            setInvoices(prev => prev.filter(inv => inv._id !== id));
        } catch (error) {
            console.error('Error deleting invoice:', error);
            alert('Failed to delete invoice.');
        }
    };

    const toggleRow = (e, id) => {
        e.stopPropagation();
        setSelected(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const getDateFilteredInvoices = () => {
        if (dateFilter === 'all') return invoices;

        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

        return invoices.filter(invoice => {
            if (!invoice.created_at) return false;
            const invoiceDate = new Date(invoice.created_at);
            const invoiceDay = new Date(invoiceDate.getFullYear(), invoiceDate.getMonth(), invoiceDate.getDate());

            if (dateFilter === 'today') {
                return invoiceDay.getTime() === today.getTime();
            }
            if (dateFilter === 'last7days') {
                const sevenDaysAgo = new Date(today);
                sevenDaysAgo.setDate(today.getDate() - 7);
                return invoiceDay >= sevenDaysAgo;
            }
            if (dateFilter === 'lastmonth') {
                const thirtyDaysAgo = new Date(today);
                thirtyDaysAgo.setDate(today.getDate() - 30);
                return invoiceDay >= thirtyDaysAgo;
            }
            if (dateFilter === 'custom') {
                if (customStartDate) {
                    const start = new Date(customStartDate);
                    if (invoiceDay < new Date(start.getFullYear(), start.getMonth(), start.getDate())) return false;
                }
                if (customEndDate) {
                    const end = new Date(customEndDate);
                    if (invoiceDay > new Date(end.getFullYear(), end.getMonth(), end.getDate())) return false;
                }
                return true;
            }
            return true;
        });
    };

    const dateFilteredInvoices = getDateFilteredInvoices();

    const statusCounts = dateFilteredInvoices.reduce((acc, invoice) => {
        const key = invoice.status || 'pending';
        acc[key] = (acc[key] || 0) + 1;
        return acc;
    }, {});
    statusCounts.all = dateFilteredInvoices.length;

    const filteredInvoices = [...dateFilteredInvoices]
        .filter(invoice => statusFilter === 'all' || invoice.status === statusFilter)
        .sort((a, b) => {
            const orderA = STATUS_ORDER[a.status] || 5;
            const orderB = STATUS_ORDER[b.status] || 5;
            if (orderA !== orderB) return orderA - orderB;

            const dateA = a.created_at ? new Date(a.created_at).getTime() : 0;
            const dateB = b.created_at ? new Date(b.created_at).getTime() : 0;
            return dateB - dateA;
        });

    const selectedInvoices = filteredInvoices.filter(inv => selected.has(inv._id));
    const selectedCount = selectedInvoices.length;
    const acceptedSelected = selectedInvoices.filter(inv => inv.status === 'accepted');
    // A payment sheet can be rebuilt for something already paid - reprinting a
    // run is normal - so both states are exportable.
    const payableSelected = selectedInvoices.filter(inv => ZOHO_SYNCED.has(inv.status));
    const payableVisible = filteredInvoices.filter(inv => ZOHO_SYNCED.has(inv.status));
    const syncedSelected = selectedInvoices.filter(inv => ZOHO_SYNCED.has(inv.status));

    const allVisibleSelected = filteredInvoices.length > 0 && filteredInvoices.every(inv => selected.has(inv._id));
    const someVisibleSelected = filteredInvoices.some(inv => selected.has(inv._id));

    useEffect(() => {
        if (selectAllRef.current) {
            selectAllRef.current.indeterminate = someVisibleSelected && !allVisibleSelected;
        }
    }, [someVisibleSelected, allVisibleSelected]);

    const toggleAll = () => {
        setSelected(allVisibleSelected ? new Set() : new Set(filteredInvoices.map(inv => inv._id)));
    };

    const handleBulkDelete = async () => {
        const ids = selectedInvoices.map(inv => inv._id);
        if (!ids.length) return;

        const syncedCount = syncedSelected.length;
        const plural = ids.length > 1 ? 's' : '';

        if (!window.confirm(`Delete ${ids.length} invoice${plural}?`)) return;

        // Anything already in Zoho needs a deliberate second yes, because
        // removing it here does not remove the bill from the books.
        let includeSynced = false;
        if (syncedCount > 0) {
            const remaining = ids.length - syncedCount;
            includeSynced = window.confirm(
                `${syncedCount} of these already have a bill in Zoho Books.\n\n` +
                `Deleting them here will not remove them from Zoho, so the portal and your books ` +
                `will no longer agree — and nothing will flag it.\n\n` +
                `OK — delete those too.\n` +
                `Cancel — leave them alone and delete only the other ${remaining}.`
            );
            if (!includeSynced && remaining === 0) return;
        }

        setBulkBusy(true);
        try {
            const { data } = await axios.post(
                `${import.meta.env.VITE_BACKEND_URL}/verification/invoices/bulk-delete`,
                { ids, include_synced: includeSynced }
            );
            if (data.skipped > 0) {
                alert(`Deleted ${data.deleted}. Left ${data.skipped} alone because they already exist in Zoho.`);
            }
            setSelected(new Set());
            await fetchInvoices();
        } catch (error) {
            console.error('Error deleting invoices:', error);
            alert('Failed to delete the selected invoices. Nothing was changed.');
        } finally {
            setBulkBusy(false);
        }
    };

    const handleDownloadPaymentSheet = async () => {
        // The ticked rows if any are ticked, otherwise every accepted row passing
        // the current filters - same behaviour as the reimbursement export, so
        // Finance doesn't have to learn two different rules.
        const source = payableSelected.length > 0 ? payableSelected : payableVisible;
        const ids = source.map(inv => inv._id);

        if (!ids.length) {
            alert('Nothing to export. The payment sheet covers accepted invoices, and none match the current filters.');
            return;
        }

        setBulkBusy(true);
        try {
            // Built on the server so bank account numbers stay out of the browser.
            const response = await axios.post(
                `${import.meta.env.VITE_BACKEND_URL}/verification/payment-sheet`,
                { ids },
                { responseType: 'blob' }
            );

            const url = window.URL.createObjectURL(new Blob([response.data]));
            const link = document.createElement('a');
            link.href = url;
            link.download = `Payment_Sheet_${new Date().toISOString().split('T')[0]}.xlsx`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.URL.revokeObjectURL(url);

            const notes = [];
            const skipped = Number(response.headers['x-skipped-no-amount'] || 0);
            const rowCount = response.headers['x-row-count'];
            const missing = response.headers['x-missing-bank-details'];

            if (skipped > 0) {
                notes.push(
                    `${skipped} row${skipped === 1 ? ' has' : 's have'} a blank amount. ` +
                    `Those were accepted before invoice data was kept, so the amount was ` +
                    `deleted and can't be recovered — fill them in from the PDF before uploading.`
                );
            }
            if (missing) {
                notes.push(
                    `No bank details on record for: ${missing}. Those rows are in the sheet ` +
                    `with the bank columns blank — fill them in before uploading.`
                );
            }
            const tds = response.headers['x-tds-deducted'];
            const unverified = response.headers['x-tds-unverified-base'];
            if (tds) {
                // notes.push(`Amounts are net of TDS. Deducted — ${tds}.`);
            }
            if (unverified) {
                notes.push(
                    `No GST found on: ${unverified}. TDS was taken on the full amount, ` +
                    `which is right if the vendor bills without GST and wrong if the tax ` +
                    `wasn't read off the invoice. Worth checking those against the PDF.`
                );
            }
            // Offer to mark them paid, rather than doing it automatically. A
            // download is not a payment: the file may never be uploaded, rows
            // get removed, payments bounce. Skipping the date leaves everything
            // as it was, so downloading to check a figure changes nothing.
            //
            // The notes ride along in the same dialog. They used to be an
            // alert() fired first, which meant dismissing a wall of text before
            // the thing you actually had to decide appeared.
            setPaidPrompt({
                ids: source.map(inv => inv._id),
                rowCount: Number(rowCount || ids.length),
                notes,
                // The date the bank will actually pay, from the sheet itself -
                // not today. A sheet downloaded on the 3rd pays on the 5th, and
                // every paid figure is keyed to when the money moved.
                date: toDateInput(response.headers['x-payment-run-date']),
                time: '',
            });
        } catch (error) {
            console.error('Error building payment sheet:', error);
            alert('Could not build the payment sheet. Nothing was changed.');
        } finally {
            setBulkBusy(false);
        }
    };

    const handleCancelSchedule = async (id) => {
        if (!window.confirm('Cancel the scheduled payment for this invoice? It stays in Accepted and will not be marked paid automatically.')) return;
        try {
            await axios.post(
                `${import.meta.env.VITE_BACKEND_URL}/verification/invoices/cancel-scheduled-payment`,
                { ids: [id] }
            );
            fetchInvoices();
        } catch (error) {
            console.error('Error cancelling scheduled payment:', error);
            alert('Could not cancel it. Nothing was changed.');
        }
    };

    const confirmMarkPaid = async () => {
        if (!paidPrompt?.date) return;
        setBulkBusy(true);
        try {
            // The pickers give a local date and time. Sent as
            // "2026-10-29T12:10" the server has no way to know which zone that
            // is and reads it as UTC - five and a half hours late from here, so
            // a payment set for noon would not settle until evening.
            // toISOString() converts it to a real instant.
            //
            // A date with no time stays a plain date: midnight UTC is close
            // enough for something being recorded after the fact, and
            // converting it would shift it to the previous day.
            const paidOn = paidPrompt.time
                ? new Date(`${paidPrompt.date}T${paidPrompt.time}`).toISOString()
                : paidPrompt.date;

            const { data } = await axios.post(
                `${import.meta.env.VITE_BACKEND_URL}/verification/invoices/bulk-mark-paid`,
                { ids: paidPrompt.ids, paid_on: paidOn }
            );
            setPaidPrompt(null);
            const count = data.scheduled ?? data.marked;
            const skipped = data.skipped
                ? `\n\n${data.skipped} were left alone — already paid, scheduled, or no longer accepted.`
                : '';
            alert(
                data.status === 'scheduled'
                    ? `${count} invoice(s) scheduled to be marked paid on ${data.paid_on.replace('T', ' ')}.` +
                      `\n\nThey stay in Accepted until then. Cancel from the Accepted tab if the run changes.${skipped}`
                    : `Marked ${count} invoice(s) paid on ${data.paid_on}.${skipped}`
            );
            fetchInvoices();
        } catch (error) {
            console.error('Error marking paid:', error);
            alert(error?.response?.data?.detail || 'Could not mark these paid. Nothing was changed.');
        } finally {
            setBulkBusy(false);
        }
    };

    const handleBulkMarkPaid = async () => {
        const ids = acceptedSelected.map(inv => inv._id);
        if (!ids.length) return;

        const plural = ids.length > 1 ? 's' : '';
        if (!window.confirm(`Mark ${ids.length} invoice${plural} as paid?`)) return;

        setBulkBusy(true);
        try {
            const { data } = await axios.post(
                `${import.meta.env.VITE_BACKEND_URL}/verification/invoices/bulk-mark-paid`,
                { ids }
            );
            if (data.skipped > 0) {
                alert(`Marked ${data.marked} as paid. Skipped ${data.skipped} that were not in the accepted state.`);
            }
            setSelected(new Set());
            await fetchInvoices();
        } catch (error) {
            console.error('Error marking invoices paid:', error);
            alert('Failed to mark the selected invoices as paid. Nothing was changed.');
        } finally {
            setBulkBusy(false);
        }
    };

    const getStatusStyle = (status) => {
        switch (status) {
            case 'rejected':
                return 'bg-red-100 text-red-800 border-red-200';
            case 'duplicate':
                return 'bg-amber-100 text-amber-800 border-amber-200';
            case 'paid':
                return 'bg-emerald-100 text-emerald-800 border-emerald-200';
            case 'accepted':
                return 'bg-green-100 text-green-800 border-green-200';
            case 'edited':
                return 'bg-blue-100 text-blue-800 border-blue-200';
            case 'pending':
            default:
                return 'bg-yellow-100 text-yellow-800 border-yellow-200';
        }
    };

    if (loading) {
        return (
            <div className="bg-white shadow-sm rounded-2xl overflow-hidden border border-slate-200">
                <div className="px-6 py-6 border-b border-slate-100 sm:px-8">
                    <div className="h-6 w-40 rounded bg-slate-200 animate-pulse" />
                    <div className="mt-3 h-4 w-72 rounded bg-slate-100 animate-pulse" />
                </div>
                <div className="divide-y divide-slate-100">
                    {Array.from({ length: 6 }).map((_, i) => (
                        <div key={i} className="px-6 py-5 sm:px-8 flex items-center gap-6">
                            <div className="h-4 w-24 rounded bg-slate-100 animate-pulse" />
                            <div className="h-4 w-28 rounded bg-slate-100 animate-pulse" />
                            <div className="h-4 w-32 rounded bg-slate-100 animate-pulse hidden sm:block" />
                            <div className="h-6 w-20 rounded-full bg-slate-100 animate-pulse ml-auto" />
                        </div>
                    ))}
                </div>
            </div>
        );
    }

    return (
        <div className="bg-white shadow-sm rounded-2xl overflow-hidden border border-slate-200">
            <div className="px-6 py-6 border-b border-slate-100 bg-white sm:px-8">
                <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                        <h3 className="text-xl leading-6 font-bold text-slate-900 tracking-tight">Invoices</h3>
                        <p className="mt-2 max-w-2xl text-sm text-slate-500 font-medium">
                            Review and verify these newly ingested invoices or track their processing status.
                        </p>
                    </div>
                    <div className="flex items-center gap-3">
                        {/* Always available, like the reimbursement export. With rows
                            ticked it covers those; with none ticked, every accepted
                            invoice currently on screen. */}
                        <button
                            onClick={handleDownloadPaymentSheet}
                            disabled={bulkBusy}
                            title="Bank payment sheet for the ticked rows, or for every accepted invoice matching the current filters"
                            className="flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white whitespace-nowrap transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            <Download size={16} />
                            Payment Sheet
                            <span className="rounded-full bg-indigo-500/60 px-2 text-xs font-bold">
                                {payableSelected.length > 0 ? payableSelected.length : payableVisible.length}
                            </span>
                        </button>
                        <div className="bg-indigo-50 text-indigo-700 px-4 py-2 rounded-lg font-semibold text-sm whitespace-nowrap">
                            {filteredInvoices.length} of {dateFilteredInvoices.length} shown
                        </div>
                    </div>
                </div>

                <div className="mt-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                    <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-100 p-1">
                        {STATUS_TABS.map(tab => {
                            const isActive = statusFilter === tab.key;
                            return (
                                <button
                                    key={tab.key}
                                    onClick={() => setStatusFilter(tab.key)}
                                    className={clsx(
                                        'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors',
                                        isActive
                                            ? 'bg-white text-indigo-700 shadow-sm'
                                            : 'text-slate-500 hover:text-slate-800'
                                    )}
                                >
                                    <span className={clsx('h-1.5 w-1.5 rounded-full', tab.dot)} />
                                    {tab.label}
                                    <span
                                        className={clsx(
                                            'rounded-full px-1.5 text-xs font-bold',
                                            isActive ? 'bg-indigo-50 text-indigo-700' : 'bg-slate-200/70 text-slate-500'
                                        )}
                                    >
                                        {statusCounts[tab.key] || 0}
                                    </span>
                                </button>
                            );
                        })}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <Filter size={16} className="text-slate-400 shrink-0" />
                        <select
                            value={dateFilter}
                            onChange={(e) => setDateFilter(e.target.value)}
                            className="text-sm border-slate-200 rounded-lg text-slate-700 py-1.5 pl-3 pr-8 focus:ring-1 focus:ring-indigo-500 focus:border-indigo-500 bg-slate-50 cursor-pointer"
                        >
                            <option value="all">All Time</option>
                            <option value="today">Today</option>
                            <option value="last7days">Last 7 Days</option>
                            <option value="lastmonth">Last 30 Days</option>
                            <option value="custom">Custom Range</option>
                        </select>

                        {dateFilter === 'custom' && (
                            <div className="flex items-center gap-2">
                                <input
                                    type="date"
                                    value={customStartDate}
                                    onChange={(e) => setCustomStartDate(e.target.value)}
                                    className="text-sm border border-slate-300 rounded-lg text-slate-700 py-1.5 px-3 focus:outline-none focus:ring-1 focus:ring-indigo-500 focus:border-indigo-500 bg-white"
                                />
                                <span className="text-slate-400 text-sm">to</span>
                                <input
                                    type="date"
                                    value={customEndDate}
                                    onChange={(e) => setCustomEndDate(e.target.value)}
                                    className="text-sm border border-slate-300 rounded-lg text-slate-700 py-1.5 px-3 focus:outline-none focus:ring-1 focus:ring-indigo-500 focus:border-indigo-500 bg-white"
                                />
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {selectedCount > 0 && (
                <div className="flex flex-wrap items-center gap-3 border-b border-indigo-100 bg-indigo-50/70 px-6 py-3 sm:px-8">
                    <span className="text-sm font-bold text-indigo-900">
                        {selectedCount} selected
                    </span>
                    {syncedSelected.length > 0 && (
                        <span className="flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800">
                            <AlertCircle size={12} />
                            {syncedSelected.length} already in Zoho
                        </span>
                    )}

                    <div className="ml-auto flex flex-wrap items-center gap-2">
                        {acceptedSelected.length > 0 && (
                            <button
                                onClick={handleBulkMarkPaid}
                                disabled={bulkBusy}
                                className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                <Check size={15} />
                                Mark as Paid ({acceptedSelected.length})
                            </button>
                        )}
                        <button
                            onClick={handleBulkDelete}
                            disabled={bulkBusy}
                            className="flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-sm font-semibold text-red-600 transition-colors hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            <Trash2 size={15} />
                            Delete
                        </button>
                        <button
                            onClick={() => setSelected(new Set())}
                            disabled={bulkBusy}
                            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-semibold text-slate-500 transition-colors hover:text-slate-800 disabled:opacity-50"
                        >
                            <X size={15} />
                            Clear
                        </button>
                    </div>
                </div>
            )}

            <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                    <thead>
                        <tr className="bg-slate-50 border-b border-slate-200">
                            <th className="w-12 px-6 py-3.5">
                                <input
                                    ref={selectAllRef}
                                    type="checkbox"
                                    checked={allVisibleSelected}
                                    onChange={toggleAll}
                                    disabled={filteredInvoices.length === 0}
                                    aria-label="Select all invoices"
                                    className="h-4 w-4 cursor-pointer rounded border-slate-300 accent-indigo-600"
                                />
                            </th>
                            <th className="px-6 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Invoice</th>
                            <th className="px-6 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Arrived</th>
                            <th className="px-6 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Vendor</th>
                            <th className="px-6 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Expected Payment</th>
                            <th className="px-6 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Status</th>
                            <th className="sticky right-0 bg-slate-50 px-4 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider text-right">
                                Actions
                            </th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                        {filteredInvoices.length === 0 ? (
                            <tr>
                                <td colSpan="7" className="px-6 py-16 text-center">
                                    <div className="flex flex-col items-center justify-center space-y-3">
                                        <div className="w-12 h-12 rounded-full bg-green-50 flex items-center justify-center">
                                            <span className="text-3xl">🎉</span>
                                        </div>
                                        <p className="text-lg font-medium text-slate-900">You're all caught up!</p>
                                        <p className="text-sm text-slate-500">No invoices match your filters.</p>
                                    </div>
                                </td>
                            </tr>
                        ) : (
                            filteredInvoices.map((invoice) => {
                                const isSelected = selected.has(invoice._id);
                                const vendorName = invoice.vendor_name || invoice.invoice_data?.vendor_name;
                                // Top level first: that is where accepted and backfilled
                                // records keep it. The hex fallback means the record has
                                // no invoice data left at all.
                                const invoiceNumber = invoice.invoice_number
                                    || invoice.accepted_data?.invoice_number
                                    || invoice.invoice_data?.invoice_number
                                    || invoice._id.substring(invoice._id.length - 8).toUpperCase();
                                const vendorExists = invoice.vendor_exists;
                                const showMissingVendorWarning = !vendorName || vendorExists === false;
                                const dateObj = invoice.created_at ? new Date(invoice.created_at) : null;
                                const hasRejectRemark = invoice.status === 'rejected' && invoice.remark;
                                const due = describeDueDate(invoice);

                                return (
                                    <tr
                                        key={invoice._id}
                                        onClick={() => navigate(`/review/${invoice._id}`)}
                                        className={clsx(
                                            'cursor-pointer transition-colors group',
                                            isSelected ? 'bg-indigo-50/60 hover:bg-indigo-50' : 'hover:bg-slate-50/80'
                                        )}
                                    >
                                        <td className="w-12 px-6 py-4" onClick={(e) => e.stopPropagation()}>
                                            <input
                                                type="checkbox"
                                                checked={isSelected}
                                                onChange={(e) => toggleRow(e, invoice._id)}
                                                aria-label={`Select invoice ${invoiceNumber}`}
                                                className="h-4 w-4 cursor-pointer rounded border-slate-300 accent-indigo-600"
                                            />
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap">
                                            <div className="text-sm font-semibold text-indigo-600 group-hover:text-indigo-800 transition-colors">
                                                {invoiceNumber}
                                            </div>
                                            <div className="text-xs text-slate-400 mt-1 font-mono">
                                                ID: {invoice._id.substring(0, 8)}...
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap">
                                            {dateObj ? (
                                                <div className="flex items-center text-sm text-slate-600">
                                                    <Clock size={14} className="mr-2 text-slate-400" />
                                                    {dateObj.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                                                </div>
                                            ) : (
                                                <span className="text-sm text-slate-400">-</span>
                                            )}
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap">
                                            {vendorName ? (
                                                <span className="text-sm font-medium text-slate-900">{vendorName}</span>
                                            ) : (
                                                <span className="text-sm text-slate-400 italic">Unknown</span>
                                            )}
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap">
                                            <div className="flex flex-col items-start gap-1">
                                                <span className={clsx('text-sm', DUE_TONE[due.tone].text)}>
                                                    {due.text}
                                                </span>
                                                {due.sub && (
                                                    <span className={clsx(
                                                        'text-xs font-bold px-2 py-0.5 rounded-full border w-max',
                                                        DUE_TONE[due.tone].sub
                                                    )}>
                                                        {due.sub}
                                                    </span>
                                                )}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4">
                                            <div className="flex flex-col items-start gap-1.5">
                                                <span className={`px-3 py-1 inline-flex text-xs leading-5 font-bold rounded-full border ${getStatusStyle(invoice.status)}`}>
                                                    {invoice.status}
                                                </span>
                                                {hasRejectRemark && (
                                                    <div className="flex items-center text-red-600 bg-red-50 px-2.5 py-1 rounded-full w-max max-w-[220px] border border-red-100" title={invoice.remark}>
                                                        <AlertCircle size={12} className="mr-1 flex-shrink-0" />
                                                        <span className="text-xs font-bold truncate">{invoice.remark}</span>
                                                    </div>
                                                )}
                                                {invoice.status === 'duplicate' && invoice.duplicate_of && (
                                                    <button
                                                        onClick={(e) => { e.stopPropagation(); navigate(`/review/${invoice.duplicate_of}`); }}
                                                        title="Open the invoice this one appears to repeat"
                                                        className="flex items-center text-amber-700 bg-amber-50 px-2.5 py-1 rounded-full w-max border border-amber-200 hover:bg-amber-100 transition-colors"
                                                    >
                                                        <AlertCircle size={12} className="mr-1" />
                                                        <span className="text-xs font-bold">Compare with original</span>
                                                    </button>
                                                )}
                                                {invoice.bank_check?.status === 'mismatch' && (
                                                    <div
                                                        title={[
                                                            ...(invoice.bank_check.differences || []).map(
                                                                d => `${d.field}: invoice says ${d.on_invoice}, we have ${d.on_record}`
                                                            ),
                                                            invoice.bank_check.matched_vendor?.name
                                                                ? `Compared against: ${invoice.bank_check.matched_vendor.name}`
                                                                : null,
                                                        ].filter(Boolean).join('\n')}
                                                        className="flex items-center text-white bg-red-600 px-2.5 py-1 rounded-full w-max border border-red-700"
                                                    >
                                                        <AlertCircle size={12} className="mr-1 flex-shrink-0" />
                                                        <span className="text-xs font-bold">
                                                            Bank details changed
                                                        </span>
                                                    </div>
                                                )}
                                                {/* A payment that will happen on its own must be
                                                    visible, or an invoice sitting in Accepted looks
                                                    like nobody has dealt with it. */}
                                                {invoice.payment_scheduled_at && (
                                                    <button
                                                        onClick={(e) => { e.stopPropagation(); handleCancelSchedule(invoice._id); }}
                                                        title="Click to cancel this scheduled payment"
                                                        className="flex items-center text-violet-700 bg-violet-50 px-2.5 py-1 rounded-full w-max border border-violet-200 hover:bg-violet-100 transition-colors"
                                                    >
                                                        <Clock size={12} className="mr-1 flex-shrink-0" />
                                                        <span className="text-xs font-bold">
                                                            Paying {formatScheduled(invoice.payment_scheduled_at)}
                                                        </span>
                                                    </button>
                                                )}
                                                {/* Missing fields, shown on the row rather than only
                                                    inside the invoice. A missing GST is the one that
                                                    costs: the vendor re-issues, and the correction
                                                    arrives weeks later looking like a duplicate. */}
                                                {(invoice.data_warnings || []).map(w => (
                                                    <div
                                                        key={w.code}
                                                        title={w.detail}
                                                        className="flex items-center text-orange-800 bg-orange-50 px-2.5 py-1 rounded-full w-max border border-orange-200"
                                                    >
                                                        <AlertCircle size={12} className="mr-1 flex-shrink-0" />
                                                        <span className="text-xs font-bold">{w.label}</span>
                                                    </div>
                                                ))}
                                                {invoice.bank_check?.status === 'unverified' && (
                                                    <div
                                                        title="This invoice carries bank details but the vendor master has none to check them against"
                                                        className="flex items-center text-amber-800 bg-amber-50 px-2.5 py-1 rounded-full w-max border border-amber-200"
                                                    >
                                                        <AlertCircle size={12} className="mr-1" />
                                                        <span className="text-xs font-bold">Bank not on file</span>
                                                    </div>
                                                )}
                                                {showMissingVendorWarning && (
                                                    <div className="flex items-center text-rose-600 bg-rose-50 px-2.5 py-1 rounded-full w-max border border-rose-100">
                                                        <AlertCircle size={12} className="mr-1" />
                                                        <span className="text-xs font-bold">Unregistered Vendor</span>
                                                    </div>
                                                )}
                                            </div>
                                        </td>
                                        <td className={clsx(
                                            'sticky right-0 px-4 py-4 whitespace-nowrap text-right shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.15)] transition-colors',
                                            isSelected ? 'bg-indigo-50/60 group-hover:bg-indigo-50' : 'bg-white group-hover:bg-slate-50'
                                        )}>
                                            <div className="flex items-center justify-end gap-1">
                                                {invoice.pdf_url && (
                                                    <a
                                                        href={`${import.meta.env.VITE_BACKEND_URL}${invoice.pdf_url}`}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        onClick={(e) => e.stopPropagation()}
                                                        title="View Original PDF"
                                                        className="p-2 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                                                    >
                                                        <FileText size={16} />
                                                    </a>
                                                )}
                                                <button
                                                    onClick={(e) => handleDelete(e, invoice._id)}
                                                    className="p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                                                    title="Delete Invoice"
                                                >
                                                    <Trash2 size={16} />
                                                </button>
                                                <ChevronRight size={18} className="text-slate-300 group-hover:text-indigo-500 transition-colors ml-1" />
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>

            {/* Asked after the sheet downloads, never applied automatically.
                Downloading is not paying: the file may never be uploaded, rows
                get pulled before it is, payments bounce. Closing this without
                a date leaves every invoice exactly as it was, so downloading
                to check a figure is harmless. */}
            {paidPrompt && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
                    <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
                        <h3 className="text-lg font-bold text-slate-900">Mark these as paid?</h3>
                        <p className="mt-2 text-sm text-slate-600">
                            The sheet has {paidPrompt.rowCount} row{paidPrompt.rowCount === 1 ? '' : 's'}.
                           Choose the date your bank will make the payment. Your paid totals will be updated based on this date.
                        </p>

                        {paidPrompt.notes?.length > 0 && (
                            <div className="mt-4 max-h-44 overflow-y-auto rounded-lg bg-amber-50 border border-amber-200 p-3">
                                {paidPrompt.notes.map((note, i) => (
                                    <p key={i} className={`text-xs text-amber-900 ${i ? 'mt-2' : ''}`}>
                                        {note}
                                    </p>
                                ))}
                            </div>
                        )}

                        <div className="mt-5 grid grid-cols-2 gap-3">
                            <div>
                                <label className="block text-sm font-semibold text-slate-700">
                                    Payment date
                                </label>
                                <input
                                    type="date"
                                    value={paidPrompt.date || ''}
                                    onChange={(e) => setPaidPrompt({ ...paidPrompt, date: e.target.value })}
                                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-sm font-semibold text-slate-700">
                                    Time <span className="font-normal text-slate-400">(optional)</span>
                                </label>
                                <input
                                    type="time"
                                    value={paidPrompt.time || ''}
                                    onChange={(e) => setPaidPrompt({ ...paidPrompt, time: e.target.value })}
                                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                                />
                            </div>
                        </div>
                        <p className="mt-2 text-xs text-slate-500">
                            {paidPrompt.date && new Date(`${paidPrompt.date}T${paidPrompt.time || '00:00'}`) > new Date()
                                ? <>They stay in <strong>Accepted</strong> until then, and are marked
                                    paid automatically on that date. You can cancel before then.</>
                                : <>That date has already passed, so they will be marked paid now.</>}
                        </p>

                        <div className="mt-6 flex justify-end gap-3">
                            <button
                                onClick={() => setPaidPrompt(null)}
                                disabled={bulkBusy}
                                className="rounded-lg px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                            >
                                Not yet
                            </button>
                            <button
                                onClick={confirmMarkPaid}
                                disabled={bulkBusy || !paidPrompt.date}
                                className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                {bulkBusy ? 'Marking…' : 'Mark as Paid'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
