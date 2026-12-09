import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from '../i18n/i18n';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
    };
  }

  static getDerivedStateFromError(error: Error): State {
    console.error('[ErrorBoundary] Error caught:', error);
    return {
      hasError: true,
      error,
      errorInfo: null,
    };
  }

  override componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('[ErrorBoundary] Component stack:', errorInfo.componentStack);
    console.error('[ErrorBoundary] Error details:', error);
    this.setState({
      error,
      errorInfo,
    });
  }

  // Plain t(), not useT(): this is a class, and it renders once after a crash.
  // t() is synchronous and falls back to English, so it cannot itself throw here.
  override render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            width: '100vw',
            height: '100vh',
            background: '#1a1a1a',
            color: '#ff6b6b',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
            fontFamily: 'monospace',
            fontSize: '14px',
            overflow: 'auto',
          }}
        >
          <h1 style={{ color: '#ff6b6b', marginBottom: '20px' }}>
            {t('error.title')}
          </h1>
          <div
            style={{
              background: '#2a2a2a',
              padding: '20px',
              borderRadius: '8px',
              maxWidth: '800px',
              width: '100%',
              overflow: 'auto',
            }}
          >
            <h2 style={{ color: '#61dafb', marginBottom: '10px' }}>{t('error.error')}</h2>
            <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
              {this.state.error?.toString()}
            </pre>
            {this.state.errorInfo && (
              <>
                <h2 style={{ color: '#61dafb', marginTop: '20px', marginBottom: '10px' }}>
                  {t('error.stack')}
                </h2>
                <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '12px' }}>
                  {this.state.errorInfo.componentStack}
                </pre>
              </>
            )}
          </div>
          <button
            onClick={() => window.location.reload()}
            style={{
              marginTop: '20px',
              padding: '10px 20px',
              background: '#61dafb',
              border: 'none',
              borderRadius: '4px',
              color: '#1a1a1a',
              fontSize: '16px',
              cursor: 'pointer',
              fontWeight: 'bold',
            }}
          >
            {t('error.reload')}
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
