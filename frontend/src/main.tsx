import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import EnhancedApp from "./EnhancedApp";
import "./styles.css";
import "./workspace.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <EnhancedApp />
  </StrictMode>,
);
