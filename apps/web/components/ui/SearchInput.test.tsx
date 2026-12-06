import React from "react";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SearchInput } from "./SearchInput";

describe("SearchInput", () => {
  it("renders one labelled search control with reserved leading space", () => {
    const html = renderToStaticMarkup(
      <SearchInput value="" onChange={() => undefined} placeholder="Search stock" aria-label="Search reports" />,
    );
    expect(html).toContain('type="search"');
    expect(html).toContain('aria-label="Search reports"');
    expect(html).toContain("pr-search-input");
    expect(html).toContain("pr-search-field__icon");
  });

  it("adds an end adornment only when a populated value can be cleared", () => {
    const populated = renderToStaticMarkup(
      <SearchInput value="stock" onChange={() => undefined} onClear={() => undefined} aria-label="Search stock" />,
    );
    const empty = renderToStaticMarkup(
      <SearchInput value="" onChange={() => undefined} onClear={() => undefined} aria-label="Search stock" />,
    );
    expect(populated).toContain('data-has-end-adornment="true"');
    expect(populated).toContain('aria-label="Clear search"');
    expect(empty).toContain('data-has-end-adornment="false"');
    expect(empty).not.toContain('aria-label="Clear search"');
  });

  it("forwards compact sizing and ordinary input attributes", () => {
    const html = renderToStaticMarkup(
      <SearchInput value="" onChange={() => undefined} size="compact" disabled name="query" autoComplete="off" aria-label="Search query" />,
    );
    expect(html).toContain('data-size="compact"');
    expect(html).toContain("disabled");
    expect(html).toContain('name="query"');
    expect(html).toContain('autoComplete="off"');
  });

  it("announces loading and reserves the trailing adornment", () => {
    const html = renderToStaticMarkup(
      <SearchInput value="stock" onChange={() => undefined} loading aria-label="Search stock" />,
    );
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('data-has-end-adornment="true"');
    expect(html).toContain('aria-label="Loading search results"');
  });
});
