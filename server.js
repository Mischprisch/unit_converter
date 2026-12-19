const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");

const port = Number(process.env.PORT) || 3000;

const staticFiles = new Map([
    ["/", { file: "index.html", type: "text/html; charset=utf-8" }],
    ["/index.html", { file: "index.html", type: "text/html; charset=utf-8" }],
    ["/weight.html", { file: "weight.html", type: "text/html; charset=utf-8" }],
    ["/temperature.html", { file: "temperature.html", type: "text/html; charset=utf-8" }],
    ["/styles.css", { file: "styles.css", type: "text/css; charset=utf-8" }],
    ["/pages/length_result.html", { file: "pages/length_result.html", type: "text/html; charset=utf-8" }],
    ["/pages/weight_result.html", { file: "pages/weight_result.html", type: "text/html; charset=utf-8" }],
    ["/pages/temperature_result.html", { file: "pages/temperature_result.html", type: "text/html; charset=utf-8" }]
]);

const resultPages = {
    length: "pages/length_result.html",
    weight: "pages/weight_result.html",
    temperature: "pages/temperature_result.html"
};

const conversionRoutes = new Map([
    ["/convert/length", "length"],
    ["/convert/weight", "weight"],
    ["/convert/temperature", "temperature"]
]);

const units = {
    length: {
        millimeter: { label: "mm", meters: 0.001 },
        centimeter: { label: "cm", meters: 0.01 },
        meter: { label: "m", meters: 1 },
        kilometer: { label: "km", meters: 1000 },
        inch: { label: "in", meters: 0.0254 },
        foot: { label: "ft", meters: 0.3048 },
        yard: { label: "yd", meters: 0.9144 },
        mile: { label: "mi", meters: 1609.344 }
    },
    weight: {
        milligram: { label: "mg", kilograms: 0.000001 },
        gram: { label: "g", kilograms: 0.001 },
        kilogram: { label: "kg", kilograms: 1 },
        ounce: { label: "oz", kilograms: 0.028349523125 },
        pound: { label: "lb", kilograms: 0.45359237 }
    },
    temperature: {
        celsius: { label: "°C" },
        fahrenheit: { label: "°F" },
        kelvin: { label: "K" }
    }
};

function send(response, status, body, contentType = "text/html; charset=utf-8") {
    response.writeHead(status, {
        "Content-Type": contentType,
        "X-Content-Type-Options": "nosniff"
    });
    response.end(body);
}

async function readForm(request) {
    const chunks = [];
    let size = 0;

    for await (const chunk of request) {
        size += chunk.length;
        if (size > 8192) {
            const error = new Error("The submitted form is too large.");
            error.statusCode = 413;
            throw error;
        }
        chunks.push(chunk);
    }

    return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function hasUnit(category, unit) {
    return Object.prototype.hasOwnProperty.call(units[category], unit);
}

function convertTemperature(value, from, to) {
    let celsius;
    if (from === "celsius") {
        celsius = value;
    } else if (from === "fahrenheit") {
        celsius = (value - 32) * 5 / 9;
    } else {
        celsius = value - 273.15;
    }

    if (to === "celsius") {
        return celsius;
    }
    if (to === "fahrenheit") {
        return celsius * 9 / 5 + 32;
    }
    return celsius + 273.15;
}

function formatNumber(value) {
    const rounded = Number(value.toPrecision(12));
    return new Intl.NumberFormat(undefined, {
        maximumFractionDigits: 8
    }).format(rounded);
}

function calculate(category, form) {
    const amountText = form.get("amount");
    const from = form.get("from");
    const to = form.get("to");
    const amount = Number(amountText);

    if (amountText === null || amountText.trim() === "" || !Number.isFinite(amount)) {
        return { status: 400, message: "Enter a valid number to convert." };
    }
    if (!from || !to || !hasUnit(category, from) || !hasUnit(category, to)) {
        return { status: 400, message: "Choose a valid unit to convert from and to." };
    }
    if (category !== "temperature" && amount < 0) {
        return { status: 400, message: "Length and weight cannot be negative." };
    }
    if (category === "temperature" && from === "kelvin" && amount < 0) {
        return { status: 400, message: "Kelvin cannot be below zero." };
    }

    let result;
    if (category === "temperature") {
        result = convertTemperature(amount, from, to);
        if (to === "kelvin" && result < -1e-10) {
            return { status: 400, message: "A temperature cannot be below absolute zero." };
        }
        if (to === "kelvin" && Math.abs(result) < 1e-10) {
            result = 0;
        }
    } else {
        const baseUnit = category === "length" ? "meters" : "kilograms";
        result = amount * units[category][from][baseUnit] / units[category][to][baseUnit];
    }

    if (!Number.isFinite(result)) {
        return { status: 400, message: "That value is too large to convert." };
    }

    return {
        status: 200,
        message: `${formatNumber(amount)} ${units[category][from].label} = ${formatNumber(result)} ${units[category][to].label}`
    };
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[character]);
}

async function renderResult(category, result) {
    const template = await fs.readFile(path.join(__dirname, resultPages[category]), "utf8");
    const outputPattern = /(<output\b[^>]*>)[\s\S]*?(<\/output>)/i;
    if (!outputPattern.test(template)) {
        throw new Error(`The ${category} result page is missing its output element.`);
    }
    return template.replace(outputPattern, (match, openingTag, closingTag) =>
        `${openingTag}${escapeHtml(result.message)}${closingTag}`);
}

const server = http.createServer(async (request, response) => {
    try {
        const url = new URL(request.url, "http://localhost");

        if (request.method === "GET" && staticFiles.has(url.pathname)) {
            const file = staticFiles.get(url.pathname);
            const contents = await fs.readFile(path.join(__dirname, file.file));
            send(response, 200, contents, file.type);
            return;
        }

        if (request.method === "POST" && conversionRoutes.has(url.pathname)) {
            const contentType = request.headers["content-type"] || "";
            if (!contentType.startsWith("application/x-www-form-urlencoded")) {
                send(response, 415, "Submit the converter form using its standard form encoding.", "text/plain; charset=utf-8");
                return;
            }

            const category = conversionRoutes.get(url.pathname);
            const form = await readForm(request);
            const result = calculate(category, form);
            const page = await renderResult(category, result);
            send(response, result.status, page);
            return;
        }

        send(response, 404, "Page not found.", "text/plain; charset=utf-8");
    } catch (error) {
        console.error(error);
        const status = error.statusCode || 500;
        send(
            response,
            status,
            status === 413 ? "The submitted form is too large." : "The server could not process the request.",
            "text/plain; charset=utf-8"
        );
    }
});

server.listen(port, "127.0.0.1", () => {
    console.log(`Unit converter running at http://localhost:${port}`);
});
