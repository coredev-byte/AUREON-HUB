import { createRoot } from "react-dom/client"
import "@/shared/carbono.css"
import "./assistant.css"
import { startState } from "@/shared/state"
import { AssistantApp } from "./Assistant"

startState()
createRoot(document.getElementById("root")!).render(<AssistantApp />)
