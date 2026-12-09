import React, { useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export default function ScrollPicker({ label, options, value, onChange, placeholder, getLabel = option => option }) {
  const details = useRef(null);
  const [query, setQuery] = useState("");
  const matches = options.filter(option => getLabel(option).toLowerCase().includes(query.trim().toLowerCase()));
  const selectedLabel = value ? getLabel(value) : placeholder;
  return <div className="mergelens-picker">
    <span>{label}</span>
    <details ref={details} onToggle={event => { if (!event.currentTarget.open) setQuery(""); }}>
      <summary aria-label={label + ": " + selectedLabel}>
        <span>{selectedLabel}</span><ChevronDown size={16} aria-hidden="true" />
      </summary>
      <div className="mergelens-picker-panel">
        <input type="search" aria-label={"Search " + label.toLowerCase()}
          placeholder={"Search " + label.toLowerCase()} value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} />
        <ul aria-label={label + " options"}>
          {matches.map(option => <li key={getLabel(option)}>
            <button type="button" aria-pressed={option === value} onClick={() => {
              onChange(option);
              details.current.open = false;
              details.current.querySelector("summary").focus();
            }}><span>{getLabel(option)}</span>{option === value && <Check size={15} aria-hidden="true" />}</button>
          </li>)}
        </ul>
        {!matches.length && <p>No matches.</p>}
      </div>
    </details>
  </div>;
}
