import React, { useId, useState } from 'react';

/** A collapsible inspector section (the hand-written water-event and hazard panels). */
export const Section: React.FC<{ title: string; children: React.ReactNode; defaultOpen?: boolean }> = ({
  title,
  children,
  defaultOpen = false,
}) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const bodyId = useId();
  return (
    <div className="ws-form-group">
      <button
        type="button"
        className="ws-form-group-title ws-section-toggle"
        aria-expanded={isOpen}
        aria-controls={bodyId}
        onClick={() => setIsOpen(!isOpen)}
      >
        {title}
        <span aria-hidden="true" className={isOpen ? 'ws-chevron is-open' : 'ws-chevron'}>
          ▼
        </span>
      </button>
      <div id={bodyId} hidden={!isOpen}>
        {children}
      </div>
    </div>
  );
};
