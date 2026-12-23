import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  scopeName?: string;
}

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: unknown): State {
    const msg =
      error instanceof Error
        ? error.message
        : typeof error === 'string' && error.trim()
        ? error
        : 'خطأ غير متوقع في عرض الواجهة';
    return {
      hasError: true,
      errorMessage: msg || 'خطأ غير متوقع في عرض الواجهة',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[ErrorBoundary:${this.props.scopeName || 'app'}]`, error, info);
  }

  private handleSafeReload = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  private handleHardReload = () => {
    window.location.reload();
  };

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-[260px] flex items-center justify-center p-4">
          <div className="max-w-md w-full bg-white rounded-2xl border border-rose-200 p-5 text-center space-y-3 shadow-sm">
            <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 mx-auto flex items-center justify-center text-2xl">
              ⚠️
            </div>
            <h2 className="font-extrabold text-base text-gray-900">
              حدث عطل مؤقت في هذه الشاشة
            </h2>
            <p className="text-xs text-gray-500 leading-relaxed">
              بياناتك وفواتيرك محفوظة بأمان في قاعدة البيانات المحلية (IndexedDB). يمكنك إعادة تحميل الوحدة بأمان.
            </p>
            <p className="text-[11px] font-mono bg-stoneBg px-3 py-1.5 rounded-xl text-rose-700 break-words" dir="ltr">
              {this.state.errorMessage}
            </p>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button type="button" onClick={this.handleSafeReload} className="btn btn-primary btn-md">
                🔄 إعادة تحميل آمنة
              </button>
              <button type="button" onClick={this.handleHardReload} className="btn btn-secondary btn-md">
                تحديث الصفحة
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
