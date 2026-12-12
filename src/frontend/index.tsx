import ReactDOM from "react-dom/client";
import React, { JSX, useEffect, useState } from "react";
import ValidateForm from "./components/ValidateForm.tsx";
import { getProduct, Product } from "../lib/product.ts";
import { FoundationsService, Service } from "./service.ts";
import ErrorBanner from "./components/ErrorBanner.tsx";
import CurriculumPanel from "./components/CurriculumPanel.tsx";
import DiagnosticsPanel from "./components/DiagnosticsPanel.tsx";
import { isAutomationActive, type AutomationStatus } from "../lib/activity_automation.ts";
import AutomationPanel from "./components/AutomationPanel.tsx";
import { AutomationService } from "./automation_service.ts";

function Brand(): JSX.Element {
  return (
    <header className="app-header">
      <img src="rosettastonks-48.png" alt="" width={28} height={28} />
      <h1>RosettaStonks</h1>
    </header>
  );
}

function UnsupportedView(): JSX.Element {
  return (
    <>
      <Brand />
      <main className="unsupported-view">
        <p>Open Rosetta Stone Foundations to use this extension.</p>
      </main>
    </>
  );
}

function App(): JSX.Element {
  const [product, setProduct] = useState<Product | "unsupported" | null>(null);
  const [service, setService] = useState<Service | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [automationService] = useState(() => new AutomationService());
  const [automationStatus, setAutomationStatus] = useState<AutomationStatus | null>(null);
  const [automationStatusKnown, setAutomationStatusKnown] = useState(false);
  const automationActive = isAutomationActive(automationStatus);

  useEffect(() => {
    getProduct()
      .then((activeProduct) => {
        setProduct(activeProduct);
        if (activeProduct === Product.Foundations) setService(new FoundationsService());
      })
      .catch(() => setProduct("unsupported"));
  }, []);

  const onClearCache = async (): Promise<void> => {
    if (!automationStatusKnown || automationActive) return;
    await browser.storage.session.clear();
  };

  if (product !== null && product !== Product.Foundations) {
    return <UnsupportedView />;
  }

  return (
    <>
      <Brand />
      <ErrorBanner error={error} />
      {product === Product.Foundations && (
        <main className="app-main">
          <AutomationPanel service={automationService} onStatusChange={setAutomationStatus} onStatusLoaded={setAutomationStatusKnown} />
          <CurriculumPanel automationActive={automationActive} />
          {service !== null && <ValidateForm service={service} onError={setError} automationActive={automationActive} />}
          <details className="advanced">
            <summary>Advanced</summary>
            <DiagnosticsPanel />
            <button type="button" className="btn-ghost" onClick={onClearCache} disabled={!automationStatusKnown || automationActive}>Clear session cache</button>
          </details>
        </main>
      )}
    </>
  );
}

const root = document.querySelector("#root");

if (root !== null) {
  ReactDOM.createRoot(root).render(<App />);
}

