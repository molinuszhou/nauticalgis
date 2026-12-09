import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Loader2 } from "lucide-react";
import { lazy, Suspense } from "react";
import { Route, Switch } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";

const Overview = lazy(() => import("./pages/Overview"));
const Datasets = lazy(() => import("./pages/Datasets"));
const Services = lazy(() => import("./pages/Services"));
const Tiles = lazy(() => import("./pages/Tiles"));
const Preview = lazy(() => import("./pages/Preview"));
const Integrate = lazy(() => import("./pages/Integrate"));
const Security = lazy(() => import("./pages/Security"));

function PageLoader() {
  return (
    <div className="min-h-screen bg-background flex items-center justify-center">
      <Loader2 className="w-7 h-7 animate-spin text-sky-400" />
    </div>
  );
}

function Router() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Switch>
        <Route path={"/"} component={Overview} />
        <Route path={"/datasets"} component={Datasets} />
        <Route path={"/services"} component={Services} />
        <Route path={"/tiles"} component={Tiles} />
        <Route path={"/preview"} component={Preview} />
        <Route path={"/integrate"} component={Integrate} />
        <Route path={"/security"} component={Security} />
        <Route path={"/404"} component={NotFound} />
        <Route component={NotFound} />
      </Switch>
    </Suspense>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="dark">
        <TooltipProvider>
          <Toaster richColors theme="dark" />
          <Router />
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
