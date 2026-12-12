import React from 'react';
import { ShieldAlert, RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error.message || 'An unexpected issue occurred.' };
  }

  componentDidCatch(error: Error) {
    console.error('SAKHI UI ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#FFF8F2] text-[#514650] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white rounded-3xl p-8 shadow-sm border border-[#F8DDE5] text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-[#F8DDE5] text-[#E85D68] flex items-center justify-center mx-auto">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <h1 className="font-display text-2xl font-semibold">Something went off track</h1>
            <p className="text-sm text-[#817780] leading-relaxed">
              SAKHI encountered an unexpected screen error. Your saved safety settings remain protected.
            </p>
            <div className="flex flex-col sm:flex-row gap-3 pt-2 justify-center">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, message: '' })}
                className="min-h-[44px] px-5 py-2.5 rounded-2xl bg-[#514650] text-white text-sm font-medium inline-flex items-center justify-center gap-2 hover:opacity-95 transition-opacity"
              >
                <RotateCcw className="w-4 h-4" />
                Try Again
              </button>
              <a
                href="tel:112"
                className="min-h-[44px] px-5 py-2.5 rounded-2xl bg-[#E85D68] text-white text-sm font-medium inline-flex items-center justify-center"
              >
                Emergency Call 112
              </a>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
