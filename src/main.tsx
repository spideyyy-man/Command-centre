import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { connect } from "./lib/store";
import "./app.css";

void connect();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
