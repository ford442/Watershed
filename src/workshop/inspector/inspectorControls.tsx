import React, { useState } from 'react';

// Collapsible section component
export const Section: React.FC<{ title: string; children: React.ReactNode; defaultOpen?: boolean }> = ({ 
  title, 
  children, 
  defaultOpen = false 
}) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  
  return (
    <div style={{ borderBottom: '1px solid #333', marginBottom: '12px' }}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        style={{
          width: '100%',
          padding: '10px 0',
          background: 'none',
          border: 'none',
          color: '#fff',
          fontSize: '13px',
          fontWeight: 600,
          textAlign: 'left',
          cursor: 'pointer',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}
      >
        {title}
        <span style={{ transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.2s' }}>
          ▼
        </span>
      </button>
      {isOpen && <div style={{ paddingBottom: '12px' }}>{children}</div>}
    </div>
  );
};

// Slider input component
export const SliderInput: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  suffix?: string;
}> = ({ label, value, min, max, step = 0.01, onChange, suffix = '' }) => (
  <div style={{ marginBottom: '12px' }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
      <label style={{ fontSize: '12px', color: '#aaa' }}>{label}</label>
      <span style={{ fontSize: '12px', color: '#fff' }}>
        {typeof value === 'number' ? value.toFixed(step < 0.1 ? 2 : 1) : value}{suffix}
      </span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      style={{
        width: '100%',
        height: '4px',
        background: 'linear-gradient(to right, #4a9eff, #ff4a4a)',
        borderRadius: '2px',
        appearance: 'none',
        cursor: 'pointer',
      }}
    />
  </div>
);

// Number input component
export const NumberInput: React.FC<{
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
}> = ({ label, value, min, max, step = 1, onChange }) => (
  <div style={{ marginBottom: '12px' }}>
    <label style={{ display: 'block', fontSize: '12px', color: '#aaa', marginBottom: '4px' }}>
      {label}
    </label>
    <input
      type="number"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
      style={{
        width: '100%',
        padding: '6px 10px',
        background: '#1a1a1a',
        border: '1px solid #333',
        borderRadius: '4px',
        color: '#fff',
        fontSize: '13px',
      }}
    />
  </div>
);
