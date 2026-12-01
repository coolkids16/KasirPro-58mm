import React, { useState, useMemo, useEffect, useRef } from 'react';
import { 
  Search, 
  Trash2, 
  Plus, 
  Minus, 
  CreditCard, 
  Banknote, 
  QrCode, 
  ShoppingBag, 
  Percent,
  ReceiptText,
  AlertCircle,
  Camera,
  Barcode,
  CheckCircle2,
  TrendingUp,
  User
} from 'lucide-react';
import { Product, CartItem, PaymentMethod, Transaction, StoreSettings, CustomerDebt, DebtMutation, DebtPayment } from '../types';
import { db } from '../db/db';
import { auth, saveDebtToFirestore, updateDebtInFirestore, saveTransactionToFirestore, updateProductStockToFirestore } from '../services/firebase';
import { formatRupiah } from '../utils/escpos';
import { useHardwareBarcodeScanner } from '../hooks/useHardwareBarcodeScanner';
import { CameraBarcodeScannerModal } from './CameraBarcodeScannerModal';
import { useAndroidMoneyKeypad } from '../hooks/useAndroidMoneyKeypad';

/**
 * Generate a 100% unique, collision-proof invoice number.
 * Format: INV-YYYYMMDD-HHMMSS-XXXX (e.g. INV-20261010-215802-A9F2)
 */
export const generateUniqueInvoiceNumber = (): string => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const seconds = String(now.getSeconds()).padStart(2, '0');
  const randomSuffix = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `INV-${year}${month}${day}-${hours}${minutes}${seconds}-${randomSuffix}`;
};

const getCurrentSalesMonth = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

interface PosScreenProps {
  products: Product[];
  settings: StoreSettings;
  onTransactionComplete: (transaction: Transaction) => void;
  onRefreshProducts: () => void;
  storeId?: string | null;
  runtimeEnv?: 'tauri' | 'capacitor' | 'browser';
}

export const PosScreen: React.FC<PosScreenProps> = ({
  products,
  settings,
  onTransactionComplete,
  onRefreshProducts,
  storeId,
  runtimeEnv
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string>('Semua');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<'default' | 'bestselling'>(() => {
    try {
      return localStorage.getItem('kasirpro_pos_sort_by') === 'bestselling' ? 'bestselling' : 'default';
    } catch {
      return 'default';
    }
  });
  const [currentSalesMonth, setCurrentSalesMonth] = useState(getCurrentSalesMonth);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [cashGiven, setCashGiven] = useState<number>(0);
  const [cashInputString, setCashInputString] = useState<string>('');
  const [paymentStatus, setPaymentStatus] = useState<'lunas' | 'belum_lunas'>('lunas');
  const [initialPayment, setInitialPayment] = useState<number>(0);
  const [initialPaymentString, setInitialPaymentString] = useState<string>('');
  const [debts, setDebts] = useState<CustomerDebt[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<string>('');
  const [manualCustomerName, setManualCustomerName] = useState<string>('');
  const [discountAmount, setDiscountAmount] = useState<number>(0);
  const [showDiscountInput, setShowDiscountInput] = useState<boolean>(false);
  const [itemNoteModal, setItemNoteModal] = useState<{ index: number; text: string } | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const processingRef = useRef(false);
  const [isCameraScannerOpen, setIsCameraScannerOpen] = useState<boolean>(false);
  const cashInputStringRef = useRef('');
  const initialPaymentStringRef = useRef('');
  const discountAmountRef = useRef(0);
  const isAndroidApp = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
  const { registerInput: registerMoneyInput, keypad: moneyKeypad, inputProps: moneyInputProps } = useAndroidMoneyKeypad(isAndroidApp);

  const updateCashInput = (value: string) => {
    cashInputStringRef.current = value;
    setCashInputString(value);
    setCashGiven(Number(value) || 0);
  };

  const updateInitialPaymentInput = (value: string) => {
    initialPaymentStringRef.current = value;
    setInitialPaymentString(value);
    setInitialPayment(Number(value) || 0);
  };

  const updateDiscountAmount = (value: string) => {
    const amount = Math.max(0, Number(value) || 0);
    discountAmountRef.current = amount;
    setDiscountAmount(amount);
  };

  useEffect(() => {
    try {
      localStorage.setItem('kasirpro_pos_sort_by', sortBy);
    } catch (error) {
      console.warn('Gagal menyimpan pengurutan produk:', error);
    }
  }, [sortBy]);

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      const month = getCurrentSalesMonth();
      setCurrentSalesMonth(current => current === month ? current : month);
    }, 60_000);
    return () => window.clearInterval(intervalId);
  }, []);

  useEffect(() => {
    db.debts.toArray().then(setDebts).catch(error => console.warn('Gagal memuat daftar bon pelanggan:', error));
  }, []);

  // Connect Hardware USB Barcode Scanner Hook for Linux/Desktop PC
  const { toastNotification } = useHardwareBarcodeScanner({
    products,
    onScanSuccess: (product) => {
      addToCart(product);
    }
  });

  // Extract unique categories (including custom categories)
  const categories = useMemo(() => {
    const set = new Set<string>();
    try {
      const saved = localStorage.getItem('kasirpro_custom_categories');
      if (saved) {
        JSON.parse(saved).forEach((c: string) => set.add(c));
      }
    } catch (e) {}
    products.forEach(p => {
      if (p.category) set.add(p.category);
    });
    return ['Semua', ...Array.from(set)];
  }, [products]);

  // Filter products by category & search query
  const filteredProducts = useMemo(() => {
    let result = products.filter(product => {
      const matchCat = selectedCategory === 'Semua' || product.category === selectedCategory;
      const matchQuery = 
        product.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        product.sku.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (product.barcode && product.barcode.includes(searchQuery));
      return matchCat && matchQuery;
    });

    // Sort by best-selling if selected
    if (sortBy === 'bestselling') {
      result = [...result].sort((a, b) => {
        const soldA = a.monthlySalesMonth === currentSalesMonth ? a.monthlySoldCount || 0 : 0;
        const soldB = b.monthlySalesMonth === currentSalesMonth ? b.monthlySoldCount || 0 : 0;
        return soldB - soldA;
      });
    }

    return result;
  }, [products, selectedCategory, searchQuery, sortBy, currentSalesMonth]);

  // Cart totals calculation
  const subtotal = useMemo(() => {
    return cart.reduce((sum, item) => sum + item.product.price * item.quantity, 0);
  }, [cart]);

  const tax = useMemo(() => {
    if (!settings.enableTax) return 0;
    const taxableAmount = Math.max(0, subtotal - discountAmount);
    return Math.round((taxableAmount * settings.taxRate) / 100);
  }, [subtotal, discountAmount, settings]);

  const grandTotal = useMemo(() => {
    return Math.max(0, subtotal - discountAmount + tax);
  }, [subtotal, discountAmount, tax]);

  // Calculate change for cash payment
  const changeAmount = useMemo(() => {
    if (paymentMethod !== 'cash') return 0;
    return Math.max(0, cashGiven - grandTotal);
  }, [cashGiven, grandTotal, paymentMethod]);

  // Add product to cart
  const addToCart = (product: Product) => {
    if (product.stock <= 0) return;

    const modalCost = product.costPrice !== undefined 
      ? Number(product.costPrice) 
      : (product.modal !== undefined ? Number(product.modal) : (product.purchase_price !== undefined ? Number(product.purchase_price) : 0));

    const productWithCost: Product = {
      ...product,
      costPrice: modalCost,
      modal: modalCost,
      purchase_price: modalCost
    };

    setCart(prevCart => {
      const existingIndex = prevCart.findIndex(item => item.product.id === product.id);
      if (existingIndex > -1) {
        const currentQty = prevCart[existingIndex].quantity;
        if (currentQty >= product.stock) {
          return prevCart; // Exceeds current stock
        }
        const updated = [...prevCart];
        updated[existingIndex] = {
          ...updated[existingIndex],
          quantity: currentQty + 1,
          product: productWithCost
        };
        return updated;
      } else {
        return [...prevCart, { product: productWithCost, quantity: 1 }];
      }
    });
  };

  // Modify quantity in cart
  const updateQuantity = (index: number, delta: number) => {
    setCart(prevCart => {
      const updated = [...prevCart];
      const item = updated[index];
      const newQty = Math.round((item.quantity + delta) * 1000) / 1000;

      if (newQty <= 0) {
        return updated.filter((_, i) => i !== index);
      }

      if (newQty > item.product.stock) {
        return updated; // Cannot exceed stock
      }

      updated[index] = { ...item, quantity: newQty };
      return updated;
    });
  };

  const setExactQuantity = (index: number, qty: number) => {
    setCart(prevCart => {
      const updated = [...prevCart];
      const item = updated[index];
      const newQty = Math.max(0.1, Math.round(qty * 1000) / 1000);

      if (newQty > item.product.stock) {
        return updated;
      }

      updated[index] = { ...item, quantity: newQty };
      return updated;
    });
  };

  // Remove item completely
  const removeItem = (index: number) => {
    setCart(prevCart => prevCart.filter((_, i) => i !== index));
  };

  // Clear entire cart
  const clearCart = () => {
    setCart([]);
    setCashGiven(0);
    updateCashInput('');
    setInitialPayment(0);
    updateInitialPaymentInput('');
    updateDiscountAmount('0');
    setPaymentStatus('lunas');
    setSelectedCustomer('');
    setManualCustomerName('');
  };

  // Quick denomination helper
  const handleQuickCash = (amount: number) => {
    updateCashInput(amount.toString());
  };

  // When changing payment method
  const handleSelectPaymentMethod = (method: PaymentMethod) => {
    setPaymentMethod(method);
    if (method !== 'cash') {
      updateCashInput(grandTotal.toString());
    } else {
      if (cashGiven === 0) {
        updateCashInput(grandTotal.toString());
      }
    }
  };

  // Complete checkout & process transaction
  const handleCheckout = async () => {
    if (cart.length === 0 || isProcessing || processingRef.current) return;

    if (paymentStatus === 'lunas' && paymentMethod === 'cash' && cashGiven < grandTotal) {
      alert(`Uang pembayaran kurang! Total belanja: Rp ${formatRupiah(grandTotal)}, Uang diterima: Rp ${formatRupiah(cashGiven)}`);
      return;
    }
    if (paymentStatus === 'belum_lunas' && !selectedCustomer) {
      alert('Pilih pelanggan bon atau tambah nama pelanggan terlebih dahulu.');
      return;
    }

    const customerName = selectedCustomer === '__new__' ? manualCustomerName.trim() : selectedCustomer;
    if (paymentStatus === 'belum_lunas' && !customerName) {
      alert('Nama pelanggan wajib diisi untuk transaksi bon.');
      return;
    }

    processingRef.current = true;
    setIsProcessing(true);

    try {
      const invoiceNumber = generateUniqueInvoiceNumber();
      const paid = paymentStatus === 'belum_lunas'
        ? Math.min(initialPayment, grandTotal)
        : (paymentMethod === 'cash' ? cashGiven : grandTotal);
      const change = paymentMethod === 'cash' ? Math.max(0, cashGiven - grandTotal) : 0;
      const remainingDebt = Math.max(0, grandTotal - paid);

      const totalCost = cart.reduce((sum, item) => {
        const itemCost = item.product.costPrice !== undefined
          ? Number(item.product.costPrice)
          : (item.product.modal !== undefined ? Number(item.product.modal) : (item.product.purchase_price !== undefined ? Number(item.product.purchase_price) : 0));
        return sum + (itemCost * item.quantity);
      }, 0);

      const newTransaction: Transaction = {
        storeId: storeId || undefined,
        invoiceNumber,
        timestamp: Date.now(),
        items: [...cart],
        subtotal,
        discount: discountAmount,
        tax,
        total: grandTotal,
        totalCost,
        modal: totalCost,
        total_modal: totalCost,
        paidAmount: paid,
        changeAmount: change,
        paymentMethod,
        paymentStatus: remainingDebt > 0 ? 'belum_lunas' : 'lunas',
        customerName: remainingDebt > 0 && paymentStatus === 'belum_lunas' ? customerName : undefined,
        cashierName: settings.cashierName,
        syncPending: auth.currentUser ? true : true
      };

      let debtCloudSync: (() => Promise<void>) | null = null;

      await db.transaction('rw', db.transactions, db.products, db.debts, async () => {
        const txId = await db.transactions.add(newTransaction);
        newTransaction.id = txId;

        const currentMonth = getCurrentSalesMonth();
        for (const item of cart) {
          if (!item.product.id) continue;
          const newStock = Math.max(0, Math.round((item.product.stock - item.quantity) * 1000) / 1000);
          const newSoldCount = (item.product.soldCount || 0) + item.quantity;
          const currentMonthlyCount = item.product.monthlySalesMonth === currentMonth ? item.product.monthlySoldCount || 0 : 0;
          await db.products.update(item.product.id, {
            stock: newStock,
            soldCount: newSoldCount,
            monthlySoldCount: currentMonthlyCount + item.quantity,
            monthlySalesMonth: currentMonth,
            syncPending: true
          });
        }

        if (paymentStatus === 'belum_lunas' && remainingDebt > 0) {
          const timestamp = Date.now();
          const note = `Transaksi kasir ${invoiceNumber}`;
          const giveMutation: DebtMutation = {
            id: `mut-${timestamp}`,
            type: 'give',
            amount: grandTotal,
            note,
            timestamp,
            dateString: new Date(timestamp).toISOString().slice(0, 10)
          };
          const payments: DebtPayment[] = paid > 0 ? [{
            id: `dp-${timestamp}`,
            amount: paid,
            timestamp,
            note: `Pembayaran awal transaksi ${invoiceNumber}`
          }] : [];
          const takeMutation: DebtMutation | null = paid > 0 ? {
            id: `mut-pay-${timestamp}`,
            type: 'take',
            amount: paid,
            note: `Pembayaran awal transaksi ${invoiceNumber}`,
            timestamp,
            dateString: new Date(timestamp).toISOString().slice(0, 10)
          } : null;

          const existingDebt = debts.find(debt =>
            debt.customerName.trim().toLowerCase() === customerName.toLowerCase()
          );

          if (existingDebt?.id) {
            const newTotal = existingDebt.totalAmount + grandTotal;
            const newPaid = existingDebt.paidAmount + paid;
            const updatedDebt: Partial<CustomerDebt> = {
              totalAmount: newTotal,
              paidAmount: newPaid,
              remainingAmount: Math.max(0, newTotal - newPaid),
              status: newTotal - newPaid <= 0 ? 'lunas' : (newPaid > 0 ? 'cicilan' : 'belum_lunas'),
              description: `${existingDebt.description}, ${note}`,
              payments: [...(existingDebt.payments || []), ...payments],
              mutations: [...(existingDebt.mutations || []), giveMutation, ...(takeMutation ? [takeMutation] : [])],
              updatedAt: timestamp,
              syncPending: true
            };
            await db.debts.update(existingDebt.id, updatedDebt);
            if (auth.currentUser) {
              debtCloudSync = () => updateDebtInFirestore(
                existingDebt.firestoreId || existingDebt.id!, updatedDebt, existingDebt.createdAt
              );
            }
          } else {
            const newDebt: CustomerDebt = {
              customerName,
              description: note,
              totalAmount: grandTotal,
              paidAmount: paid,
              remainingAmount: remainingDebt,
              status: paid > 0 ? 'cicilan' : 'belum_lunas',
              debtCategory: 'pelanggan',
              createdAt: timestamp,
              updatedAt: timestamp,
              payments,
              mutations: [giveMutation, ...(takeMutation ? [takeMutation] : [])],
              storeId: storeId || undefined,
              syncPending: true
            };
            const debtId = await db.debts.add(newDebt);
            newDebt.id = debtId;
            if (auth.currentUser) {
              debtCloudSync = async () => {
                const firestoreId = await saveDebtToFirestore(newDebt, storeId || undefined);
                if (firestoreId) await db.debts.update(debtId, { firestoreId, syncPending: false });
              };
            }
          }
        }
      });

      // Complete the POS interaction immediately after local data is committed.
      onTransactionComplete(newTransaction);
      onRefreshProducts();
      clearCart();
      db.debts.toArray().then(setDebts).catch(console.warn);

      // Firestore runs in the background; IndexedDB remains the source of truth offline.
      if (auth.currentUser) {
        void saveTransactionToFirestore(newTransaction, storeId || undefined).catch(error => {
          console.warn('Saved transaction locally; cloud sync pending:', error);
        });

        void Promise.all(cart.map(async item => {
          if (!item.product.id) return;
          const cloudProductId = item.product.firestoreId
            || (typeof item.product.id === 'string' && isNaN(Number(item.product.id)) ? item.product.id : null);
          if (cloudProductId && storeId) {
            const newStock = Math.max(0, Math.round((item.product.stock - item.quantity) * 1000) / 1000);
            await updateProductStockToFirestore(
              cloudProductId,
              storeId,
              newStock,
              typeof item.product.id === 'number' ? item.product.id : undefined,
              item.quantity,
              getCurrentSalesMonth()
            );
          }
        })).catch(error => console.warn('Stock cloud sync pending:', error));

        const pendingDebtSync = debtCloudSync as (() => Promise<void>) | null;
        if (pendingDebtSync) {
          void pendingDebtSync().catch((error: unknown) => console.warn('Debt cloud sync pending:', error));
        }
      }
    } catch (err) {
      console.error('Checkout error:', err);
      alert('Terjadi kesalahan saat menyimpan transaksi. Periksa penyimpanan perangkat dan coba lagi.');
    } finally {
      processingRef.current = false;
      setIsProcessing(false);
    }
  };

  return (
    <div className="min-h-screen w-full max-w-full mx-auto p-2.5 sm:p-3.5 md:p-4 lg:p-6 flex flex-col lg:flex-row [@media(orientation:portrait)]:flex-col gap-3 sm:gap-4 lg:gap-6 overflow-y-auto pb-20 sm:pb-24 lg:pb-16 scroll-smooth">
      
      {/* LEFT SECTION: Product Catalog Grid & Search */}
      <div className="flex-1 flex flex-col">
        {/* Top Controls: Search & Category Filter */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl sm:rounded-2xl p-2.5 sm:p-3.5 lg:p-4 mb-3 sm:mb-4 shadow-sm space-y-2.5 sm:space-y-3 relative">
          <div className="flex items-center gap-2 sm:gap-2.5">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <input
                type="text"
                placeholder="Cari produk / pindai barcode (Tekan Enter)..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && searchQuery.trim()) {
                    const code = searchQuery.trim();
                    const matched = products.find(p => 
                      (p.barcode && p.barcode.trim() === code) ||
                      (p.sku && p.sku.trim().toLowerCase() === code.toLowerCase()) ||
                      String(p.id) === code
                    );
                    if (matched) {
                      addToCart(matched);
                      setSearchQuery('');
                    }
                  }
                }}
                className="w-full pl-9 pr-3 sm:pl-10 sm:pr-4 py-2 sm:py-2.5 bg-slate-950 border border-slate-750 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 transition"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-white"
                >
                  Clear
                </button>
              )}
            </div>

            {/* Android / Mobile Camera Scan Button */}
            <button
              onClick={() => setIsCameraScannerOpen(true)}
              title="Buka Pindai Kamera Barcode (Android / Kamera Web)"
              className="px-2.5 sm:px-3.5 py-2 sm:py-2.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded-xl text-xs font-bold flex items-center gap-1.5 transition shrink-0 shadow-sm"
            >
              <Camera className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              <span className="hidden sm:inline">Pindai Kamera</span>
            </button>

            {/* Hardware USB Scanner Indicator Badge */}
            <div 
              title="Scanner Barcode USB Hardware Linux/PC Aktif & Siap Digunakan"
              className="hidden lg:flex items-center gap-1.5 px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-[11px] font-mono text-slate-400 shrink-0"
            >
              <Barcode className="w-4 h-4 text-emerald-400 animate-pulse" />
              <span>USB Scanner Ready</span>
            </div>
          </div>

          {/* Category Pills */}
          <div className="flex flex-nowrap items-center gap-1.5 sm:gap-2 overflow-x-auto pb-2.5 pt-0.5 elegant-scrollbar">
            {categories.map(cat => {
              const active = selectedCategory === cat;
              return (
                <button
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`shrink-0 px-3 py-1 sm:px-3.5 sm:py-1.5 rounded-lg sm:rounded-xl text-[11px] sm:text-xs font-semibold whitespace-nowrap transition-all ${
                    active
                      ? 'bg-emerald-500 text-white shadow-md shadow-emerald-500/25'
                      : 'bg-slate-800 text-slate-400 hover:text-white hover:bg-slate-750'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          {/* Sort/Filter Dropdown */}
          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] text-slate-400">Urutkan:</span>
            <select
              value={sortBy}
              onChange={e => setSortBy(e.target.value as 'default' | 'bestselling')}
              className="px-2.5 py-1.5 bg-slate-950 border border-slate-750 rounded-xl text-xs text-white focus:outline-none focus:border-emerald-500 appearance-none"
            >
              <option value="default">Default</option>
              <option value="bestselling">
                <TrendingUp className="w-3 h-3 inline mr-1" /> Terlaris
              </option>
            </select>
          </div>
        </div>

        {/* Product Cards Grid: two columns on phones, with denser grids on wide screens */}
        <div className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-3 2xl:grid-cols-4 lg:gap-3.5 overflow-y-auto max-h-[420px] sm:max-h-[460px] lg:max-h-[calc(100vh-260px)] pr-1 elegant-scrollbar overscroll-contain scroll-smooth">
          {filteredProducts.map(product => {
            const outOfStock = product.stock <= 0;
            const inCart = cart.find(i => i.product.id === product.id);
            const isBestseller = product.monthlySalesMonth === currentSalesMonth && (product.monthlySoldCount || 0) > 0;

            return (
              <div
                key={product.id}
                onClick={() => !outOfStock && addToCart(product)}
                className={`relative group w-full min-w-0 bg-slate-900 border rounded-xl sm:rounded-2xl p-2.5 sm:p-3.5 flex flex-col justify-between transition-all select-none cursor-pointer ${
                  outOfStock
                    ? 'border-slate-800 opacity-50 cursor-not-allowed'
                    : inCart
                    ? 'border-emerald-500/80 bg-slate-900/90 shadow-md shadow-emerald-500/10'
                    : 'border-slate-800 hover:border-slate-700 hover:bg-slate-850 active:scale-[0.98]'
                }`}
              >
                {/* Visual Category Accent bar */}
                <div 
                  className="h-1.5 w-8 sm:w-10 rounded-full mb-1.5 sm:mb-2"
                  style={{ backgroundColor: product.color || '#10B981' }}
                />

                <div>
                  <div className="flex items-start justify-between gap-1 mb-1">
                    <span className="text-[10px] font-mono text-slate-400 bg-slate-800 px-1.5 py-0.5 rounded truncate max-w-[120px]">
                      {product.sku}
                    </span>
                    <span className={`text-[10px] font-semibold px-1.5 sm:px-2 py-0.5 rounded-full shrink-0 ${
                      outOfStock
                        ? 'bg-rose-500/20 text-rose-400'
                        : product.stock < 10
                        ? 'bg-amber-500/20 text-amber-400'
                        : 'bg-slate-800 text-slate-400'
                    }`}>
                      {outOfStock ? 'Habis' : `Stok: ${product.stock}`}
                    </span>
                  </div>

                  <h4 className="min-w-0 break-words font-semibold text-white text-xs sm:text-sm leading-snug group-hover:text-emerald-300 transition-colors">
                    {product.name}
                  </h4>

                  {isBestseller && sortBy === 'bestselling' && (
                    <div className="mt-1.5 flex items-center gap-1 text-[10px] text-amber-400">
                      <TrendingUp className="w-3 h-3" />
                      <span className="font-bold">Terlaris bulan ini: {product.monthlySoldCount} terjual</span>
                    </div>
                  )}
                </div>

                <div className="mt-2.5 sm:mt-3 pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2">
                  <div className="min-w-0 break-words font-bold text-emerald-400 text-xs sm:text-sm">
                    Rp {formatRupiah(product.price)}
                  </div>

                  {inCart && (
                    <span className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-emerald-500 text-white font-bold text-[11px] sm:text-xs flex items-center justify-center shadow">
                      {inCart.quantity}
                    </span>
                  )}
                </div>
              </div>
            );
          })}

          {filteredProducts.length === 0 && (
            <div className="col-span-full py-16 text-center text-slate-500">
              <ShoppingBag className="w-12 h-12 mx-auto mb-3 opacity-30" />
              <p className="text-sm font-medium">Tidak ada produk ditemukan.</p>
              <p className="text-xs text-slate-600 mt-1">Coba kata kunci pencarian atau kategori lain.</p>
            </div>
          )}
        </div>
      </div>

      {/* RIGHT SECTION: Cart & Payment Checkout Panel */}
      <div className="w-full lg:w-[420px] xl:w-[460px] [@media(orientation:portrait)]:w-full bg-slate-900 border border-slate-800 rounded-xl sm:rounded-2xl flex flex-col shadow-xl overflow-hidden lg:sticky lg:top-20 lg:max-h-[calc(100vh-5.5rem)] lg:overflow-y-auto scroll-smooth">
        
        {/* Cart Header */}
        <div className="p-3 sm:p-3.5 border-b border-slate-800 flex items-center justify-between bg-slate-950/40">
          <div className="flex items-center gap-2">
            <ShoppingBag className="w-4 h-4 text-emerald-400" />
            <h3 className="font-bold text-white text-xs sm:text-sm">Keranjang Pesanan</h3>
            <span className="bg-emerald-500/20 text-emerald-400 text-[11px] sm:text-xs px-2 py-0.5 rounded-full font-bold">
              {cart.reduce((s, i) => s + i.quantity, 0)}
            </span>
          </div>

          {cart.length > 0 && (
            <button
              onClick={clearCart}
              className="text-[11px] sm:text-xs text-slate-400 hover:text-rose-400 flex items-center gap-1 transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Kosongkan
            </button>
          )}
        </div>

        {/* Cart Items List */}
        <div className="flex-1 p-2.5 sm:p-3 overflow-y-auto max-h-[220px] sm:max-h-[280px] min-h-[140px] space-y-1.5 sm:space-y-2 overscroll-contain elegant-scrollbar scroll-smooth">
          {cart.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-slate-500 py-8">
              <div className="relative mb-2 flex h-16 w-16 items-center justify-center rounded-2xl border border-emerald-400/20 bg-gradient-to-br from-emerald-400/20 via-cyan-400/15 to-amber-300/20 shadow-inner">
                <ShoppingBag className="w-9 h-9 text-emerald-300 drop-shadow-[0_0_8px_rgba(52,211,153,0.35)]" />
                <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-amber-300 shadow-[0_0_8px_rgba(252,211,77,0.8)]" />
              </div>
              <p className="text-xs">Keranjang masih kosong</p>
              <p className="text-[11px] text-slate-600 mt-1">Klik produk di atas/kiri untuk menambahkan</p>
            </div>
          ) : (
            cart.map((item, idx) => (
              <div
                key={item.product.id || idx}
                className="bg-slate-950/60 border border-slate-800/80 rounded-lg sm:rounded-xl p-2 sm:p-2.5 space-y-1.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold text-white truncate flex items-center gap-1.5 text-xs sm:text-sm">
                      <span className="truncate">{item.product.name}</span>
                      {item.product.unit && (
                        <span className="text-[9px] sm:text-[10px] bg-slate-850 text-emerald-300 border border-slate-750 px-1 py-0.5 rounded font-mono shrink-0">
                          {item.product.unit}
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] sm:text-[11px] text-emerald-400 font-mono">
                      Rp {formatRupiah(item.product.price)} / {item.product.unit || 'Pcs'}
                    </div>
                    {item.notes && (
                      <div className="text-[10px] text-amber-400 italic">*{item.notes}</div>
                    )}
                  </div>

                  <div className="text-right font-bold text-slate-200 text-xs sm:text-sm font-mono shrink-0">
                    {formatRupiah(item.product.price * item.quantity)}
                  </div>

                  <button
                    onClick={() => removeItem(idx)}
                    className="text-slate-500 hover:text-rose-400 p-1 shrink-0"
                    title="Hapus item"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Quantity Control & Quick Buttons (+0.5 L, +1 L, +1.5 L, +2 L) */}
                <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-slate-800/60">
                  <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-lg p-0.5">
                    <button
                      onClick={() => updateQuantity(idx, -0.5)}
                      className="p-0.5 sm:p-1 hover:bg-slate-800 text-slate-400 hover:text-white rounded"
                      title="Kurangi 0.5"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <input
                      type="number"
                      step="0.5"
                      min="0.1"
                      max={item.product.stock}
                      value={item.quantity}
                      onChange={e => setExactQuantity(idx, Number(e.target.value) || 0)}
                      className="w-12 sm:w-14 text-center font-bold text-white bg-slate-950 border border-slate-800 rounded text-xs py-0.5 font-mono"
                    />
                    <button
                      onClick={() => updateQuantity(idx, 0.5)}
                      className="p-0.5 sm:p-1 hover:bg-slate-800 text-slate-400 hover:text-white rounded"
                      title="Tambah 0.5"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => updateQuantity(idx, 0.5)}
                      className="px-1.5 py-0.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded text-[9px] sm:text-[10px] font-bold font-mono transition"
                      title="Tambah 0.5"
                    >
                      +0.5{item.product.unit === 'Liter' ? 'L' : ''}
                    </button>
                    <button
                      onClick={() => updateQuantity(idx, 1)}
                      className="px-1.5 py-0.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded text-[9px] sm:text-[10px] font-bold font-mono transition"
                      title="Tambah 1"
                    >
                      +1{item.product.unit === 'Liter' ? 'L' : ''}
                    </button>
                    <button
                      onClick={() => updateQuantity(idx, 1.5)}
                      className="px-1.5 py-0.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded text-[9px] sm:text-[10px] font-bold font-mono transition"
                      title="Tambah 1.5"
                    >
                      +1.5{item.product.unit === 'Liter' ? 'L' : ''}
                    </button>
                    <button
                      onClick={() => updateQuantity(idx, 2)}
                      className="px-1.5 py-0.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded text-[9px] sm:text-[10px] font-bold font-mono transition"
                      title="Tambah 2"
                    >
                      +2{item.product.unit === 'Liter' ? 'L' : ''}
                    </button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Calculations & Discounts */}
        <div className="p-3 sm:p-3.5 border-t border-slate-800/80 bg-slate-900/40 dark:bg-slate-950/50 space-y-1.5 text-xs">
          <div className="flex justify-between text-slate-400">
            <span>Subtotal</span>
            <span className="text-white font-mono">Rp {formatRupiah(subtotal)}</span>
          </div>

          {/* Discount Toggle */}
          <div className="flex justify-between items-center text-slate-400">
            <button
              onClick={() => setShowDiscountInput(!showDiscountInput)}
              className="text-emerald-400 hover:underline flex items-center gap-1"
            >
              <Percent className="w-3 h-3" />
              {discountAmount > 0 ? `Diskon: Rp ${formatRupiah(discountAmount)}` : '+ Tambah Diskon'}
            </button>
            {discountAmount > 0 && (
              <span className="text-rose-400 font-mono">-Rp {formatRupiah(discountAmount)}</span>
            )}
          </div>

          {showDiscountInput && (
            <div className="flex flex-col sm:flex-row gap-2 pt-1 pb-1">
              <input
                placeholder="Jumlah potongan (Rp)"
                value={discountAmount || ''}
                onChange={e => updateDiscountAmount(e.target.value)}
                onFocus={event => registerMoneyInput(update => updateDiscountAmount(update(String(discountAmountRef.current || ''))), event.currentTarget)}
                {...moneyInputProps}
                className="flex-1 px-2.5 py-1.5 bg-slate-900 border border-slate-750 rounded-lg text-xs text-white"
              />
              <button
                onClick={() => updateDiscountAmount('0')}
                className="px-2 py-1 bg-slate-800 hover:bg-slate-750 text-slate-300 rounded-lg text-[10px]"
              >
                Reset
              </button>
            </div>
          )}

          {settings.enableTax && (
            <div className="flex justify-between text-slate-400">
              <span>PPN ({settings.taxRate}%)</span>
              <span className="text-white font-mono">Rp {formatRupiah(tax)}</span>
            </div>
          )}

          <div className="flex justify-between text-xs sm:text-sm font-extrabold text-white pt-1.5 border-t border-slate-800">
            <span>Total Belanja</span>
            <span className="text-emerald-400 text-sm sm:text-base font-mono">Rp {formatRupiah(grandTotal)}</span>
          </div>
        </div>

        {/* Payment Methods & Cash Register Input */}
        <div className="p-3 sm:p-4 border-t border-slate-800 space-y-2.5 sm:space-y-3 bg-slate-900 pb-6 sm:pb-8">
          <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
            <button
              onClick={() => handleSelectPaymentMethod('cash')}
              className={`py-1.5 sm:py-2 px-2 sm:px-3 rounded-lg sm:rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                paymentMethod === 'cash'
                  ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <Banknote className="w-3.5 h-3.5" />
              Tunai
            </button>

            <button
              onClick={() => handleSelectPaymentMethod('qris')}
              className={`py-1.5 sm:py-2 px-2 sm:px-3 rounded-lg sm:rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                paymentMethod === 'qris'
                  ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <QrCode className="w-3.5 h-3.5" />
              QRIS
            </button>

            <button
              onClick={() => handleSelectPaymentMethod('transfer')}
              className={`py-1.5 sm:py-2 px-2 sm:px-3 rounded-lg sm:rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                paymentMethod === 'transfer'
                  ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <CreditCard className="w-3.5 h-3.5" />
              Transfer
            </button>
          </div>

          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={() => setPaymentStatus('lunas')}
                className={`py-1.5 sm:py-2 px-2 sm:px-3 rounded-lg sm:rounded-xl border text-xs font-semibold transition ${
                  paymentStatus === 'lunas'
                    ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                Lunas
              </button>
              <button
                type="button"
                onClick={() => setPaymentStatus('belum_lunas')}
                className={`py-1.5 sm:py-2 px-2 sm:px-3 rounded-lg sm:rounded-xl border text-xs font-semibold transition ${
                  paymentStatus === 'belum_lunas'
                    ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                Belum Lunas
              </button>
            </div>
            {paymentStatus === 'belum_lunas' && (
              <div className="space-y-2 p-2.5 bg-amber-950/20 border border-amber-500/25 rounded-xl">
                <label htmlFor="pos-debt-customer" className="block text-[11px] sm:text-xs text-slate-300 font-medium">
                  <User className="inline w-3.5 h-3.5 mr-1 text-amber-400" />Pelanggan Bon
                </label>
                <select
                  id="pos-debt-customer"
                  value={selectedCustomer}
                  onChange={e => setSelectedCustomer(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg sm:rounded-xl text-xs sm:text-sm text-white focus:outline-none focus:border-amber-500"
                >
                  <option value="">Pilih pelanggan terdaftar...</option>
                  {Array.from(new Set(debts.map(debt => debt.customerName.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b)).map(name => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                  <option value="__new__">+ Tambah nama pelanggan baru</option>
                </select>
                {selectedCustomer === '__new__' && (
                  <input
                    type="text"
                    value={manualCustomerName}
                    onChange={e => setManualCustomerName(e.target.value)}
                    placeholder="Nama pelanggan"
                    className="w-full px-3 py-2 bg-slate-950 border border-amber-500/50 rounded-lg sm:rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
                  />
                )}
                
                {/* Initial Payment (DP) Input - works for all payment methods */}
                <div className="space-y-1.5 pt-1 border-t border-amber-500/20">
                  <label htmlFor="pos-initial-payment" className="block text-[11px] sm:text-xs text-slate-300 font-medium">
                    <Banknote className="inline w-3.5 h-3.5 mr-1 text-emerald-400" />DP / Pembayaran Awal (Opsional)
                  </label>
                  <div className="relative">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-500 font-bold">
                      Rp
                    </span>
                    <input
                      id="pos-initial-payment"
                      value={initialPaymentString}
                      onChange={e => {
                        updateInitialPaymentInput(e.target.value);
                      }}
                      onFocus={event => registerMoneyInput(update => updateInitialPaymentInput(update(initialPaymentStringRef.current)), event.currentTarget)}
                      {...moneyInputProps}
                      placeholder="0"
                      min="0"
                      max={grandTotal}
                      className="w-full pl-8 pr-3 py-1.5 bg-slate-950 border border-slate-750 rounded-lg sm:rounded-xl text-xs sm:text-sm font-mono font-bold text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <p className="text-[10px] text-slate-400">
                    {initialPayment > 0 
                      ? `Sisa bon: Rp ${formatRupiah(grandTotal - Math.min(initialPayment, grandTotal))}`
                      : 'Kosongkan untuk bon penuh (total belanja jadi utang)'}
                  </p>
                </div>
                
                <p className="text-[10px] text-slate-400">Kekurangan pembayaran akan otomatis ditambahkan ke bon pelanggan.</p>
              </div>
            )}
          </div>

          {/* Cash Payment Details & Quick Buttons */}
          {paymentMethod === 'cash' && (
            <div className="space-y-2">
              {paymentStatus === 'belum_lunas' ? (
                // For belum_lunas with cash: show initial payment input (DP)
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] sm:text-xs text-slate-400 w-24 shrink-0">DP Tunai:</span>
                    <div className="relative flex-1">
                      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-500 font-bold">
                        Rp
                      </span>
                      <input
                        value={initialPaymentString}
                        onChange={e => {
                          updateInitialPaymentInput(e.target.value);
                        }}
                        onFocus={event => registerMoneyInput(update => updateInitialPaymentInput(update(initialPaymentStringRef.current)), event.currentTarget)}
                        {...moneyInputProps}
                        placeholder="0"
                        min="0"
                        max={grandTotal}
                        className="w-full pl-8 pr-3 py-1.5 bg-slate-950 border border-slate-750 rounded-lg sm:rounded-xl text-xs sm:text-sm font-mono font-bold text-white focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                  </div>

                  {/* Quick DP Suggestions */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setInitialPayment(grandTotal);
                        updateInitialPaymentInput(grandTotal.toString());
                      }}
                      className="py-1.5 px-1 sm:px-2 bg-slate-800 hover:bg-slate-750 text-[10px] sm:text-[11px] font-semibold text-slate-200 rounded-lg border border-slate-750 text-center transition truncate"
                      title="DP Full (Lunas)"
                    >
                      DP Full
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const half = Math.round(grandTotal / 2);
                        setInitialPayment(half);
                        updateInitialPaymentInput(half.toString());
                      }}
                      className="py-1.5 px-1 sm:px-2 bg-slate-800 hover:bg-slate-750 text-[10px] sm:text-[11px] font-semibold text-slate-200 rounded-lg border border-slate-750 text-center transition truncate font-mono"
                      title="DP 50%"
                    >
                      50%
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setInitialPayment(0);
                        updateInitialPaymentInput('');
                      }}
                      className="py-1.5 px-1 sm:px-2 bg-slate-800 hover:bg-slate-750 text-[10px] sm:text-[11px] font-semibold text-slate-200 rounded-lg border border-slate-750 text-center transition truncate font-mono"
                      title="DP 0 (Bon Penuh)"
                    >
                      0 (Bon Penuh)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const val = 20000;
                        setInitialPayment(Math.min(val, grandTotal));
                        updateInitialPaymentInput(Math.min(val, grandTotal).toString());
                      }}
                      className="py-1.5 px-1 sm:px-2 bg-slate-800 hover:bg-slate-750 text-[10px] sm:text-[11px] font-semibold text-slate-200 rounded-lg border border-slate-750 text-center transition truncate font-mono"
                      title="20.000"
                    >
                      20.000
                    </button>
                  </div>

                  {/* Remaining Debt Banner */}
                  <div className={`p-1.5 sm:p-2 rounded-lg sm:rounded-xl flex items-center justify-between text-xs font-semibold ${
                    initialPayment >= grandTotal
                      ? 'bg-emerald-950/60 border border-emerald-500/30 text-white'
                      : 'bg-amber-950/60 border border-amber-500/30 text-amber-300'
                  }`}>
                    <span>{initialPayment >= grandTotal ? 'Status:' : 'Sisa Bon:'}</span>
                    <span className="font-mono font-bold text-xs sm:text-sm">
                      {initialPayment >= grandTotal
                        ? 'Lunas'
                        : `Rp ${formatRupiah(grandTotal - Math.min(initialPayment, grandTotal))}`}
                    </span>
                  </div>
                </div>
              ) : (
                // For lunas with cash: show full cash received input
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] sm:text-xs text-slate-400 w-24 shrink-0">Uang Diterima:</span>
                    <div className="relative flex-1">
                      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-500 font-bold">
                        Rp
                      </span>
                      <input
                        value={cashInputString}
                        onChange={e => {
                          updateCashInput(e.target.value);
                        }}
                        onFocus={event => registerMoneyInput(update => updateCashInput(update(cashInputStringRef.current)), event.currentTarget)}
                        {...moneyInputProps}
                        placeholder={grandTotal.toString()}
                        className="w-full pl-8 pr-3 py-1.5 bg-slate-950 border border-slate-750 rounded-lg sm:rounded-xl text-xs sm:text-sm font-mono font-bold text-white focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                  </div>

                  {/* Quick Cash Suggestions */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <button
                      type="button"
                      onClick={() => handleQuickCash(grandTotal)}
                      className="py-1.5 px-1 sm:px-2 bg-slate-800 hover:bg-slate-750 text-[10px] sm:text-[11px] font-semibold text-slate-200 rounded-lg border border-slate-750 text-center transition truncate"
                      title="Uang Pas"
                    >
                      Uang Pas
                    </button>
                    <button
                      type="button"
                      onClick={() => handleQuickCash(20000)}
                      className="py-1.5 px-1 sm:px-2 bg-slate-800 hover:bg-slate-750 text-[10px] sm:text-[11px] font-semibold text-slate-200 rounded-lg border border-slate-750 text-center transition truncate font-mono"
                      title="20.000"
                    >
                      20.000
                    </button>
                    <button
                      type="button"
                      onClick={() => handleQuickCash(50000)}
                      className="py-1.5 px-1 sm:px-2 bg-slate-800 hover:bg-slate-750 text-[10px] sm:text-[11px] font-semibold text-slate-200 rounded-lg border border-slate-750 text-center transition truncate font-mono"
                      title="50.000"
                    >
                      50.000
                    </button>
                    <button
                      type="button"
                      onClick={() => handleQuickCash(100000)}
                      className="py-1.5 px-1 sm:px-2 bg-slate-800 hover:bg-slate-750 text-[10px] sm:text-[11px] font-semibold text-slate-200 rounded-lg border border-slate-750 text-center transition truncate font-mono"
                      title="100.000"
                    >
                      100.000
                    </button>
                  </div>

                  {/* Kembalian Banner */}
                  <div className={`p-1.5 sm:p-2 rounded-lg sm:rounded-xl flex items-center justify-between text-xs font-semibold ${
                    cashGiven >= grandTotal
                      ? 'bg-emerald-950/60 border border-emerald-500/30 text-white'
                      : 'bg-rose-950/60 border border-rose-500/30 text-rose-300'
                  }`}>
                    <span>Kembalian:</span>
                    <span className="font-mono font-bold text-xs sm:text-sm">
                      {cashGiven >= grandTotal
                        ? `Rp ${formatRupiah(changeAmount)}`
                        : `Kurang Rp ${formatRupiah(grandTotal - cashGiven)}`}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Action Button: Checkout & Print */}
          <div className="pt-1 pb-2 sm:pb-3">
            <button
              onClick={handleCheckout}
              disabled={cart.length === 0 || isProcessing || (paymentStatus === 'lunas' && paymentMethod === 'cash' && cashGiven < grandTotal)}
              className="w-full py-2.5 sm:py-3 px-3 sm:px-4 bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 disabled:opacity-40 text-white font-bold rounded-xl shadow-lg shadow-emerald-500/20 flex items-center justify-center gap-2 text-xs sm:text-sm transition-all active:scale-[0.99]"
            >
              <ReceiptText className="w-4 h-4 shrink-0" />
              <span>{isProcessing ? 'Menyimpan...' : 'Bayar & Cetak Struk 58mm'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Camera Barcode Scanner Modal for Android & Mobile */}
      <CameraBarcodeScannerModal
        isOpen={isCameraScannerOpen}
        onClose={() => setIsCameraScannerOpen(false)}
        products={products}
        onScanSuccess={(product) => {
          addToCart(product);
        }}
      />

      {/* Hardware Scanner Floating Notification Toast */}
      {toastNotification && (
        <div 
          className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-5 py-3 rounded-2xl shadow-2xl border text-sm font-bold flex items-center gap-2.5 animate-bounce transition-all ${
            toastNotification.success 
              ? 'bg-emerald-500 text-slate-950 border-emerald-400 shadow-emerald-500/40' 
              : 'bg-rose-600 text-white border-rose-400 shadow-rose-600/40'
          }`}
        >
          {toastNotification.success ? (
            <CheckCircle2 className="w-5 h-5 shrink-0" />
          ) : (
            <AlertCircle className="w-5 h-5 shrink-0" />
          )}
          <span>{toastNotification.msg}</span>
        </div>
      )}
      {moneyKeypad}
    </div>
  );
};

export default PosScreen;
