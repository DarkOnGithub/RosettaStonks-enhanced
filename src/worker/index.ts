import { setupListeners } from "./request.ts";
import { setupTabListeners } from "./tab.ts";
import { setupValidationListener } from "./validation.ts";
import { setupAutomationBackgroundListener } from "./automation_background.ts";

setupListeners();
setupTabListeners();
setupValidationListener();
setupAutomationBackgroundListener();

console.info("Successfully started RosettaStonks");
