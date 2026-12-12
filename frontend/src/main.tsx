import { isWeb, webApi } from "./web";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import EnhancedApp from "./EnhancedApp";
import "./styles.css";
import "./workspace.css";

if (isWeb) window.ocrApp = webApi;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <EnhancedApp />
  </StrictMode>,
);
