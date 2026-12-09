import { cn } from "@/lib/utils";
import { AlertTriangle, Home, RotateCcw } from "lucide-react";
import { Component, ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex items-center justify-center min-h-screen p-6 bg-background text-foreground">
          <div className="flex flex-col items-center w-full max-w-xl p-8 rounded-xl border border-border bg-card">
            <AlertTriangle
              size={44}
              className="text-destructive mb-4 flex-shrink-0"
            />

            <h2 className="text-lg font-semibold mb-2">页面渲染出现异常</h2>
            <p className="text-sm text-muted-foreground text-center mb-5">
              系统捕获到未处理的界面错误，您可以刷新页面或返回运行总览继续操作。
            </p>

            {import.meta.env.DEV && this.state.error?.stack && (
              <div className="p-3 w-full rounded-lg bg-muted/60 border border-border overflow-auto max-h-60 mb-5">
                <pre className="text-xs font-mono text-muted-foreground whitespace-pre-wrap break-words">
                  {this.state.error.stack}
                </pre>
              </div>
            )}

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className={cn(
                  "flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium",
                  "bg-primary text-primary-foreground",
                  "hover:opacity-90 cursor-pointer"
                )}
              >
                <RotateCcw size={15} />
                刷新页面
              </button>
              <button
                type="button"
                onClick={() => {
                  window.location.href = "/";
                }}
                className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium border border-border hover:bg-secondary cursor-pointer"
              >
                <Home size={15} />
                返回总览
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
