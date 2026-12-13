// Optional browser checks. Start the verification server on 5198 and a disposable
// headless Chromium instance with --remote-debugging-port=9227 before running.
import assert from "node:assert/strict";

const targets = await fetch("http://127.0.0.1:9227/json/list").then(r => r.json());
const socket = new WebSocket(targets.find(target => target.type === "page").webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let nextId = 0;
const pending = new Map();
socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) pending.get(message.id)?.(message);
};
async function command(method, params = {}) {
    const id = ++nextId;
    const reply = new Promise(resolve => pending.set(id, resolve));
    socket.send(JSON.stringify({ id, method, params }));
    const message = await reply;
    pending.delete(id);
    assert.ok(!message.error, JSON.stringify(message.error));
    return message.result;
}
async function evaluate(expression) {
    const response = await command("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    assert.ok(!response.exceptionDetails, JSON.stringify(response.exceptionDetails));
    return response.result.value;
}
try {
    await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await command("Page.navigate", { url: "http://127.0.0.1:5198/Identity/Account/Register" });
    for (let attempt = 0; attempt < 100; attempt++) {
        if (await evaluate('document.readyState === "complete" && !!document.querySelector("#Input_Email")')) break;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(await evaluate("document.querySelector('h1').textContent.trim()"), "Create an account");
    assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth"));
    assert.ok(await evaluate("document.querySelector('#Input_Email').labels.length"));
    assert.equal(await evaluate("document.querySelector('form input[type=email]').checkValidity()"), false);
    assert.ok(await evaluate("Boolean(window.jQuery?.validator?.unobtrusive)"));
    await evaluate("document.querySelector('.navbar-toggler').click()");
    assert.equal(await evaluate("document.querySelector('.navbar-toggler').getAttribute('aria-expanded')"), "true");
    console.log("PASS narrow viewport, labeled input, client validation and mobile navigation");

    async function visit(path) {
        await command("Page.navigate", { url: "http://127.0.0.1:5198" + path });
        for (let i = 0; i < 100; i++) {
            if (await evaluate(`location.pathname === ${JSON.stringify(path)} && document.readyState === "complete"`)) return;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.fail("Could not load " + path);
    }
    await evaluate(`(async () => {
        const fields = new FormData(document.querySelector("#Input_Email").form);
        fields.set("Input.Email", crypto.randomUUID() + "@example.test");
        const password = crypto.randomUUID() + "Aa1!";
        fields.set("Input.Password", password);
        fields.set("Input.ConfirmPassword", password);
        await fetch(location.href, { method: "POST", body: fields });
        for (const name of ["Food", "Travel"]) {
            const path = "/Categories/Create";
            const html = await (await fetch(path)).text();
            const page = new DOMParser().parseFromString(html, "text/html");
            const body = new FormData(page.querySelector("#Name").form);
            body.set("Name", name);
            await fetch(path, { method: "POST", body });
        }
    })()`);
    await visit("/Transactions/Create");
    assert.ok(await evaluate('CategoryId.validity.valueMissing && CategoryId.options[0].disabled && CategoryId.options[0].hidden'));
    const chosen = await evaluate(`(() => {
        CategoryId.selectedIndex = 2;
        CategoryId.dispatchEvent(new Event("change", { bubbles: true }));
        return CategoryId.value;
    })()`);
    assert.ok(chosen);
    assert.ok(await evaluate('Array.from(CategoryId.options).every(option => option.value) && CategoryId.checkValidity()'));
    const editPath = await evaluate(`(async () => {
        const body = new FormData(CategoryId.form);
        body.set("Amount", "15.00");
        const html = await (await fetch(location.href, { method: "POST", body })).text();
        return new DOMParser().parseFromString(html, "text/html").querySelector('a[href*="/Transactions/Edit/"]').getAttribute("href");
    })()`);
    await visit(editPath);
    assert.equal(await evaluate("CategoryId.value"), chosen);
    assert.ok(await evaluate('Array.from(CategoryId.options).every(option => option.value)'));
    console.log("PASS transaction placeholder removed after selection and saved category retained on edit");
} finally {
    socket.close();
}
