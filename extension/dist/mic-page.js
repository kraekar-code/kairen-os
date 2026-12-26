import { requestMic } from "./mic.js";
const button = document.getElementById("allow");
const message = document.getElementById("message");
async function ask() {
    button.disabled = true;
    const result = await requestMic(chrome.storage.local, (constraints) => navigator.mediaDevices.getUserMedia(constraints));
    button.disabled = false;
    if (result.ok) {
        message.textContent = "Micro autorisé. Vous pouvez fermer cet onglet et revenir au panneau Kairen.";
        message.setAttribute("role", "status");
        button.hidden = true;
    }
    else {
        message.textContent = result.message;
        message.setAttribute("role", "alert");
    }
}
button.addEventListener("click", () => void ask());
// The prompt shows as soon as the tab opens; the button is the retry.
void ask();
