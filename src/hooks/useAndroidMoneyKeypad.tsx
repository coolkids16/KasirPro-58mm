import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calculator, ChevronDown, Delete } from 'lucide-react';

type MoneyValueUpdate = (current: string) => string;
type ApplyMoneyValueUpdate = (update: MoneyValueUpdate) => void;

export const useAndroidMoneyKeypad = (enabled: boolean) => {
  const [activeUpdate, setActiveUpdate] = useState<ApplyMoneyValueUpdate | null>(null);
  const [isVisible, setIsVisible] = useState(false);
  const activeInputRef = useRef<HTMLInputElement | null>(null);
  const keypadRef = useRef<HTMLDivElement | null>(null);

  const registerInput = (applyUpdate: ApplyMoneyValueUpdate, input: HTMLInputElement) => {
    if (!enabled) return;
    const focusedElement = document.activeElement;
    if (focusedElement instanceof HTMLElement && focusedElement !== input) {
      focusedElement.blur();
    }
    activeInputRef.current = input;
    input.focus({ preventScroll: true });
    setActiveUpdate(() => applyUpdate);
    setIsVisible(true);
  };

  useEffect(() => {
    if (!enabled || !activeUpdate || !isVisible) return;

    const dismissOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (activeInputRef.current?.contains(target) || keypadRef.current?.contains(target)) return;
      activeInputRef.current = null;
      setActiveUpdate(null);
      setIsVisible(false);
    };

    document.addEventListener('pointerdown', dismissOnOutsidePointer);
    return () => document.removeEventListener('pointerdown', dismissOnOutsidePointer);
  }, [enabled, activeUpdate, isVisible]);

  const updateValue = (update: MoneyValueUpdate) => activeUpdate?.(update);

  const keypad = enabled && activeUpdate && typeof document !== 'undefined' ? createPortal((
    <div
      ref={keypadRef}
      className="fixed inset-x-0 bottom-0 z-[120] mx-auto w-full max-w-sm border border-slate-700 bg-slate-950 p-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] shadow-[0_-12px_40px_rgba(0,0,0,0.5)]"
    >
      {isVisible ? (
        <>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-400">Keypad angka</span>
            <button
              type="button"
              onClick={() => setIsVisible(false)}
              aria-label="Sembunyikan keypad angka"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-slate-300 hover:bg-slate-800"
            >
              <ChevronDown className="h-3.5 w-3.5" />
              Sembunyikan
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', '000', '0'].map(digit => (
              <button
                key={digit}
                type="button"
                onClick={() => updateValue(current => `${current}${digit}`.replace(/^0+(?=\d)/, ''))}
                className="min-h-11 rounded-lg border border-slate-700 bg-slate-800 text-base font-bold text-white active:bg-emerald-600"
              >
                {digit}
              </button>
            ))}
            <button
              type="button"
              onClick={() => updateValue(current => current.slice(0, -1))}
              aria-label="Hapus satu angka"
              className="flex min-h-11 items-center justify-center rounded-lg border border-slate-700 bg-slate-800 text-slate-300 active:bg-rose-700"
            >
              <Delete className="h-4 w-4" />
            </button>
          </div>
        </>
      ) : (
        <button
          type="button"
          onClick={() => setIsVisible(true)}
          className="inline-flex min-h-9 w-full items-center justify-center gap-2 rounded-lg bg-slate-800 px-3 text-xs font-semibold text-slate-200 hover:bg-slate-700"
        >
          <Calculator className="h-4 w-4" />
          Tampilkan keypad angka
        </button>
      )}
    </div>
  ), document.body) : null;

  return {
    registerInput,
    keypad,
    inputProps: {
      type: enabled ? 'text' : 'number' as const,
      readOnly: enabled,
      inputMode: enabled ? 'none' as const : 'numeric' as const,
      autoComplete: 'off' as const
    }
  };
};