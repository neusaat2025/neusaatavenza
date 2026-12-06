"use client";

import React, { forwardRef, type InputHTMLAttributes, type KeyboardEvent } from "react";
import { Loader2, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";

type SearchInputSize = "default" | "compact" | "dense";

export interface SearchInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "type"> {
  "aria-label": string;
  containerClassName?: string;
  size?: SearchInputSize;
  loading?: boolean;
  onClear?: () => void;
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  {
    containerClassName,
    className,
    size = "default",
    loading = false,
    onClear,
    value,
    placeholder,
    "aria-label": ariaLabel,
    onKeyDown,
    disabled,
    ...inputProps
  },
  forwardedRef,
) {
  const hasValue = typeof value === "string" ? value.length > 0 : value != null;
  const hasEndAdornment = loading || Boolean(onClear && hasValue);

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape" && onClear && hasValue) onClear();
    onKeyDown?.(event);
  }

  return (
    <div className={cn("pr-search-field", containerClassName)} data-search-field>
      <Search className="pr-search-field__icon" size={size === "dense" ? 12 : size === "compact" ? 13 : 15} aria-hidden />
      <input
        {...inputProps}
        ref={forwardedRef}
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-busy={loading || undefined}
        disabled={disabled}
        data-size={size}
        data-has-end-adornment={hasEndAdornment ? "true" : "false"}
        className={cn("pr-input pr-search-input", className)}
        onKeyDown={handleKeyDown}
      />
      {loading ? (
        <Loader2 className="pr-search-field__end animate-spin" size={13} aria-label="Loading search results" />
      ) : onClear && hasValue ? (
        <button
          type="button"
          className="pr-search-field__end pr-search-field__clear"
          onClick={onClear}
          disabled={disabled}
          aria-label="Clear search"
        >
          <X size={13} aria-hidden />
        </button>
      ) : null}
    </div>
  );
});
