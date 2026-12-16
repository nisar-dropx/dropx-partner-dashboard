"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, X } from "lucide-react";

export type SearchableSelectOption = {
  value: string;
  label: string;
  helper?: string;
  disabled?: boolean;
};

type SearchableSelectProps = {
  name: string;
  options: SearchableSelectOption[];
  defaultValue?: string | null;
  value?: string | null;
  placeholder: string;
  required?: boolean;
  disabled?: boolean;
  allowClear?: boolean;
  maxOptions?: number;
  emptyMessage?: string;
  onValueChange?: (value: string) => void;
};

export function SearchableSelect({ name, options, defaultValue, value: controlledValue, placeholder, required, disabled, allowClear = true, maxOptions = 30, emptyMessage = 'No matches', onValueChange }: SearchableSelectProps) {
  const isControlled = controlledValue !== undefined;
  const initialValue = isControlled ? controlledValue ?? "" : defaultValue ?? "";
  const initialOption = options.find((option) => option.value === initialValue);
  const [value, setValue] = useState(initialValue);
  const [query, setQuery] = useState(initialOption?.label ?? "");
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef(initialValue);
  const queryRef = useRef(initialOption?.label ?? "");
  const defaultValueRef = useRef(defaultValue ?? "");
  const optionsRef = useRef(options);
  const disabledRef = useRef(disabled);
  const allowClearRef = useRef(allowClear);
  const onValueChangeRef = useRef(onValueChange);

  const filteredOptions = useMemo(() => {
    const term = query.trim().toLowerCase();
    const selected = options.find((option) => option.value === value);
    const showingSelectedLabel = selected?.label.toLowerCase() === term;
    const matches = !term || showingSelectedLabel
      ? options
      : options.filter((option) => `${option.label} ${option.helper ?? ""}`.toLowerCase().includes(term));
    const limited = matches.slice(0, maxOptions);
    // Keep the current value visible even when it falls outside the capped window.
    if (selected && !limited.some((option) => option.value === selected.value)) {
      return [selected, ...limited.slice(0, Math.max(0, maxOptions - 1))];
    }
    return limited;
  }, [maxOptions, options, query, value]);

  function choose(option: SearchableSelectOption) {
    if (disabledRef.current || option.disabled) return;
    const changed = option.value !== valueRef.current;
    valueRef.current = option.value;
    queryRef.current = option.label;
    setValue(option.value);
    setQuery(option.label);
    setOpen(false);
    if (changed) onValueChangeRef.current?.(option.value);
  }

  function clearSelection() {
    if (disabledRef.current || !allowClearRef.current) return;
    const changed = Boolean(valueRef.current);
    valueRef.current = "";
    queryRef.current = "";
    setValue("");
    setQuery("");
    setOpen(false);
    if (changed) onValueChangeRef.current?.("");
  }

  function syncExactMatch() {
    const queryValue = inputRef.current?.value ?? queryRef.current;
    const term = queryValue.trim().toLowerCase();
    const currentOptions = optionsRef.current;
    const match = currentOptions.find((option) => !option.disabled && (
      option.label.toLowerCase() === term || (option.helper ?? "").toLowerCase() === term
    ));
    if (match) {
      choose(match);
      return;
    }

    if (!queryValue.trim() && allowClearRef.current) {
      valueRef.current = "";
      queryRef.current = "";
      setValue("");
      setQuery("");
      onValueChangeRef.current?.("");
    } else {
      const selected = currentOptions.find((option) => option.value === valueRef.current);
      queryRef.current = selected?.label ?? "";
      setQuery(queryRef.current);
    }
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;

    function closeOnOutsideClick(event: MouseEvent) {
      if (!wrapperRef.current?.contains(event.target as Node)) {
        syncExactMatch();
      }
    }

    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [open]);

  useEffect(() => {
    inputRef.current?.setCustomValidity(required && !value ? "Select an option from the list." : "");
  }, [required, value]);

  useEffect(() => {
    optionsRef.current = options;
    disabledRef.current = disabled;
    allowClearRef.current = allowClear;
    onValueChangeRef.current = onValueChange;
  }, [allowClear, disabled, onValueChange, options]);

  useEffect(() => {
    if (isControlled) return;
    const nextDefaultValue = defaultValue ?? "";
    if (nextDefaultValue === defaultValueRef.current) return;

    defaultValueRef.current = nextDefaultValue;
    const selected = options.find((option) => option.value === nextDefaultValue);
    valueRef.current = nextDefaultValue;
    queryRef.current = selected?.label ?? "";
    setValue(nextDefaultValue);
    setQuery(selected?.label ?? "");
    setOpen(false);
  }, [defaultValue, isControlled, options]);

  useEffect(() => {
    if (!isControlled) return;

    const currentValue = controlledValue ?? "";
    const selected = options.find((option) => option.value === currentValue);
    if (value !== currentValue) {
      valueRef.current = currentValue;
      queryRef.current = selected?.label ?? "";
      setValue(currentValue);
      setQuery(selected?.label ?? "");
      return;
    }
    if (!open && query !== (selected?.label ?? "")) {
      queryRef.current = selected?.label ?? "";
      setQuery(selected?.label ?? "");
    }
  }, [controlledValue, isControlled, open, options, query, value]);

  return (
    <div className="searchable-select" ref={wrapperRef}>
      <input disabled={disabled} type="hidden" name={name} value={value} required={required} />
      <div className={`searchable-control ${open ? "open" : ""} ${disabled ? "disabled" : ""}`}>
        <input
          aria-required={required}
          autoComplete="off"
          className="searchable-input"
          disabled={disabled}
          onBlur={() => window.setTimeout(syncExactMatch, 180)}
          onChange={(event) => {
            const nextQuery = event.target.value;
            queryRef.current = nextQuery;
            setQuery(nextQuery);
            if (!nextQuery.trim() && allowClearRef.current) {
              valueRef.current = "";
              setValue("");
              onValueChangeRef.current?.("");
            }
            setOpen(true);
          }}
          onFocus={() => !disabled && setOpen(true)}
          placeholder={placeholder}
          ref={inputRef}
          required={required}
          value={query}
        />
        {value && !disabled && allowClear ? (
          <button
            aria-label="Clear selected option"
            className="searchable-clear"
            onMouseDown={(event) => event.preventDefault()}
            onClick={clearSelection}
            type="button"
          >
            <X aria-hidden="true" size={14} strokeWidth={2.4} />
          </button>
        ) : null}
        <button
          aria-label={open ? "Close options" : "Open options"}
          className="searchable-toggle"
          disabled={disabled}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => !disabled && setOpen((current) => !current)}
          type="button"
        >
          <ChevronDown aria-hidden="true" size={16} strokeWidth={2.4} />
        </button>
      </div>
      {open ? (
        <div className="searchable-menu">
          {filteredOptions.length ? filteredOptions.map((option, index) => (
            <button
              disabled={option.disabled}
              className={`searchable-option ${option.value === value ? "selected" : ""}`}
              key={`${name}-${option.value || "blank"}-${option.label}-${index}`}
              onMouseDown={(event) => {
                event.preventDefault();
                choose(option);
              }}
              onClick={() => choose(option)}
              type="button"
            >
              <span>{option.label}</span>
              {option.helper ? <small>{option.helper}</small> : null}
            </button>
          )) : (
            <div className="searchable-empty">{options.length ? 'No matches' : emptyMessage}</div>
          )}
        </div>
      ) : null}
    </div>
  );
}
