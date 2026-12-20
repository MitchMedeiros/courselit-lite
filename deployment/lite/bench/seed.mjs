// Fills a fresh courselit-lite site with made-up but realistic content
// through CourseLit's own public API, so every record is one the app itself
// would write: courses with sections and long text lessons, and students.
//
//   node seed.mjs --url http://localhost:3000 --key <api key>
//        [--owner admin@example.com] [--courses 12] [--lessons 20]
//        [--users 1500]
//
// Prints a JSON summary (product ids and page ids) for load.mjs.

import { parseArgs } from "node:util";

const { values } = parseArgs({
    options: {
        url: { type: "string", default: "http://localhost:3000" },
        key: { type: "string" },
        domain: { type: "string", default: "main" },
        courses: { type: "string", default: "12" },
        lessons: { type: "string", default: "20" },
        users: { type: "string", default: "1500" },
        owner: { type: "string" },
    },
});
if (!values.key) {
    console.error("--key is required");
    process.exit(1);
}

const headers = {
    "x-api-key": values.key,
    domain: values.domain,
    "content-type": "application/json",
};

async function api(method, path, body) {
    const response = await fetch(`${values.url}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    if (!response.ok) {
        throw new Error(
            `${method} ${path}: ${response.status} ${text.slice(0, 300)}`,
        );
    }
    return text ? JSON.parse(text) : {};
}

const WORDS =
    "figure eggbeater scull boost vertical split ballet leg barracuda flamingo crane knight porpoise thrust spin twist rotation layout pattern transition lift platform hybrid synchro rhythm count tempo breath extension height stability core flexibility routine judge execution artistry difficulty".split(
        " ",
    );
const word = (i) => WORDS[(i * 7919) % WORDS.length];
function sentence(seed, length = 14) {
    const words = Array.from({ length }, (_, i) => word(seed + i * 31));
    return words.join(" ").replace(/^./, (c) => c.toUpperCase()) + ".";
}
function paragraph(seed, sentences = 6) {
    return Array.from({ length: sentences }, (_, i) =>
        sentence(seed + i * 101),
    ).join(" ");
}
/** A ProseMirror document of about `kb` kilobytes, like a written lesson. */
function lessonDoc(seed, kb = 8) {
    const content = [];
    let size = 0;
    let i = 0;
    while (size < kb * 1024) {
        if (i % 4 === 0) {
            content.push({
                type: "heading",
                attrs: { level: 2 },
                content: [{ type: "text", text: sentence(seed + i, 5) }],
            });
        }
        const text = paragraph(seed + i * 977);
        content.push({ type: "paragraph", content: [{ type: "text", text }] });
        size += text.length;
        i++;
    }
    return { type: "doc", content };
}

async function pool(items, size, fn) {
    const results = [];
    let next = 0;
    await Promise.all(
        Array.from({ length: size }, async () => {
            while (next < items.length) {
                const index = next++;
                results[index] = await fn(items[index], index);
            }
        }),
    );
    return results;
}

const summary = { products: [] };
const courseCount = Number(values.courses);
const lessonCount = Number(values.lessons);

async function seedCourse(c) {
    const product = await api("POST", "/api/products", {
        title: `${sentence(c * 13, 3).replace(".", "")} level ${c + 1} ${Date.now().toString(36)}`,
        type: "course",
    });
    const sections = [];
    for (let s = 0; s < 3; s++) {
        const section = await api(
            "POST",
            `/api/products/${product.productId}/sections`,
            {
                name: `Part ${s + 1}: ${sentence(c * 100 + s, 3).replace(".", "")}`,
            },
        );
        sections.push(section.groupId || section.id || section.sectionId);
    }
    // One at a time: a course document takes one lesson write at a time.
    for (let l = 0; l < lessonCount; l++) {
        await api("POST", `/api/products/${product.productId}/lessons`, {
            title: sentence(c * 1000 + l, 4).replace(".", ""),
            type: "text",
            content: lessonDoc(c * 1000 + l, 4 + (l % 3) * 4),
            groupId: sections[l % sections.length],
            requiresEnrollment: l > 1,
            published: true,
        });
    }
    let updated = product;
    try {
        await api("POST", `/api/products/${product.productId}/payment-plans`, {
            name: "Free",
            type: "free",
        });
        updated = await api("PATCH", `/api/products/${product.productId}`, {
            description: JSON.stringify(lessonDoc(c, 2)),
            published: true,
            privacy: "public",
        });
    } catch (err) {
        console.error(`could not publish ${product.productId}: ${err.message}`);
    }
    console.error(`course ${c + 1}/${courseCount} with ${lessonCount} lessons`);
    return {
        productId: product.productId,
        slug: updated.slug || product.slug,
        pageId: updated.pageId || product.pageId,
    };
}

// Publishing needs the school owner to have a name.
if (values.owner) {
    await api("PATCH", "/api/user", {
        email: values.owner,
        name: "School Owner",
    });
}

summary.products = await pool(
    Array.from({ length: courseCount }, (_, c) => c),
    3,
    seedCourse,
);

const userCount = Number(values.users);
await pool(
    Array.from({ length: userCount }, (_, u) => u),
    6,
    (u) =>
        api("POST", "/api/user", {
            email: `student${u}@example.com`,
            name: `Student ${u}`,
            subscribedToUpdates: u % 3 === 0,
        }),
);
console.error(`${userCount} students`);
summary.users = userCount;
console.log(JSON.stringify(summary));
