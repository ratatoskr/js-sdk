// A plugin project. package.json's `"wraith"` can override its paths.

import { Validator } from "@cfworker/json-schema";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const manifestFile = "wraith.json";
export const schemaUrl = "https://hub.wraith.io/schema/v1/wraith.json";

/**
 * wraith.json, see schemaUrl.
 * @typedef {object} Manifest
 * @property {string} id
 * @property {"plugin" | "project"} kind
 * @property {string} version
 * @property {number} apiVersion the version of Wraith's API it's made for. Wraith won't load it without one
 * @property {string} title
 * @property {string} summary
 * @property {string} [description] Markdown
 * @property {string} [descriptionFile] a Markdown file relative to wraith.json, instead of description. Packages get it as description
 * @property {string} [license]
 * @property {string} [author]
 * @property {string} [homepage]
 * @property {string} [repo] where its source is
 * @property {string[]} [tags] like camera, for finding it on the hub
 * @property {string} [icon] a picture in the package, like icon.png
 * @property {string[]} [images] screenshots in the package
 * @property {string} [wraith]
 * @property {Game[]} [games] the games it's for. Left out means any game
 * @property {string | { id: string, variants?: string[] }} [engine] every game made with it too, like unity. Its games are ones known to be made with it
 * @property {string} [provider]
 * @property {"load" | "wait" | "provided"} [clrMode]
 * @property {boolean} [autoLoad]
 * @property {boolean} [library] code for other plugins, with nothing of its own to use
 * @property {string[]} [provides] features from the hub's list it gives the games it's for, like posing
 * @property {string[]} [depends]
 * @property {Record<string, string>} [devDepends] for building against ones you're working on: a name from depends to its folder or wraith.json. Left out of packages
 */

/**
 * @typedef {object} Game one it's for. Any of its ids or exes will do
 * @property {string} [name] what the plugin calls it, like cs3
 * @property {string} [schema] its namespace in the plugin's schema family, like Cs3
 * @property {string[]} [ids]
 * @property {string[]} [exes]
 * @property {string[]} [tested] copies it was tested on: store builds like steam:18234455, or sha512: and an exe's hash
 * @property {"x64" | "x86"} [arch] the one build that runs it
 * @property {string[]} [provides] what it gives this game, instead of provides
 */

/**
 * @typedef {object} Project
 * @property {string} root
 * @property {string} name its manifest's id
 * @property {string} manifestFile
 * @property {Manifest} manifest
 * @property {string} entry
 * @property {string} public
 * @property {string} outDir
 * @property {4 | 8} pointerSize
 */

/** @returns {Project} */
export function loadProject(root) {
    const path = join(root, manifestFile);
    if (!existsSync(path)) throw new Error(`${root} has no ${manifestFile}`);
    const text = readFileSync(path, "utf8");
    // These first, as they say more than the schema would
    let raw = null;
    try {
        raw = JSON.parse(text);
    } catch {}
    if (raw && (raw.kind ?? "plugin") !== "plugin") throw new Error(`${manifestFile} must say "kind": "plugin"`);
    if (raw && raw.provider !== "js") throw new Error(`${manifestFile} must say "provider": "js"`);
    const manifest = readManifest(text);
    const name = manifest.id;

    let options = {};
    try {
        options = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).wraith ?? {};
    } catch {}
    const entry = options.entry ?? ["src/main.ts", "src/main.js"].find((e) => existsSync(join(root, e))) ?? "src/main.ts";
    // Plugins only for 32-bit games get 4-byte pointers
    const games = manifest.games ?? [];
    const pointerSize = options.pointerSize ?? (games.length > 0 && games.every((g) => g.arch === "x86") ? 4 : 8);
    return {
        root,
        name,
        manifestFile,
        manifest,
        entry,
        public: options.public ?? "public",
        outDir: options.outDir ?? "dist",
        pointerSize,
    };
}

/** Parses wraith.json's text. Throws if it isn't JSON or doesn't fit the schema. */
export function readManifest(text, file = manifestFile) {
    let manifest;
    try {
        manifest = JSON.parse(text);
    } catch (e) {
        throw new Error(`${file} isn't valid JSON: ${e.message}`);
    }
    const problems = validateManifest(manifest);
    if (problems.length) throw new Error(`${file} doesn't fit ${schemaUrl}:\n  ${problems.join("\n  ")}`);
    return manifest;
}

/**
 * wraith.json's text as it goes in a package: without devDepends, which only means something in
 * your checkout, and with descriptionFile's text as description. `dir` is wraith.json's folder. As
 * it was if there's nothing to change.
 */
export function packagedManifest(text, dir = ".") {
    const m = JSON.parse(text.replace(/^\uFEFF/, ""));
    if (m.devDepends === undefined && m.descriptionFile === undefined) return text;
    delete m.devDepends;
    if (m.descriptionFile !== undefined) {
        if (m.description !== undefined) throw new Error(`${manifestFile} has description and descriptionFile. Keep one`);
        const file = join(dir, m.descriptionFile);
        if (!existsSync(file)) throw new Error(`${manifestFile}'s descriptionFile ${m.descriptionFile} isn't there`);
        m.description = readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim();
        delete m.descriptionFile;
    }
    return JSON.stringify(m, null, 2) + "\n";
}

/** How long to wait for the hub's schema. */
const fetchTimeout = 15000;

/** The hub's schema, as it is now, so what the hub takes is what passes here. Needs the hub, unless
 * WRAITH_SCHEMA_FILE names a copy, like the hub checkout's. */
async function loadSchema() {
    const file = process.env.WRAITH_SCHEMA_FILE;
    if (file) return JSON.parse(readFileSync(file, "utf8"));
    let res;
    try {
        res = await fetch(schemaUrl, { signal: AbortSignal.timeout(fetchTimeout) });
    } catch (e) {
        throw new Error(`Can't get ${schemaUrl} to check wraith.json against: ${e.message}`);
    }
    if (!res.ok) throw new Error(`Can't get ${schemaUrl} to check wraith.json against: ${res.status} ${res.statusText}`);
    return res.json();
}

const schema = await loadSchema();
const validator = new Validator(schema, "2020-12", false);

/** The schema's node at a JSON pointer into a manifest, for its limits. */
function nodeAt(location) {
    let node = schema;
    for (const part of location.replace(/^#\/?/, "").split("/").filter(Boolean)) {
        const parent = node;
        node = /^\d+$/.test(part) ? node?.items : node?.properties?.[part];
        // Like games' items, which are `#/$defs/game`
        if (node?.$ref?.startsWith("#/$defs/")) node = { ...schema.$defs[node.$ref.slice("#/$defs/".length)], description: node.description };
        // A list's items say what they are on the list
        if (node && !node.description && parent?.items === node) node = { ...node, description: parent.description };
    }
    return node ?? {};
}

const where = (location) => {
    const parts = location.replace(/^#\/?/, "").split("/").filter(Boolean);
    return parts.length ? parts.map((p) => (/^\d+$/.test(p) ? `[${p}]` : `"${p}"`)).join(".").replaceAll(".[", "[") : "it";
};

/** One of the validator's errors, said plainly. Null for ones that only wrap others. */
function plain(m, e) {
    const at = where(e.instanceLocation);
    const node = nodeAt(e.instanceLocation);
    switch (e.keyword) {
        case "required": {
            const key = /"([^"]+)"/.exec(e.error)?.[1];
            return at === "it" ? `"${key}" is required` : `${at} needs "${key}"`;
        }
        case "false":
            return `${at} isn't a field`;
        case "anyOf":
            return /^#\/games\/\d+$/.test(e.instanceLocation) ? `${at} needs "ids" or "exes"` : `${at} doesn't fit`;
        case "not":
            if (e.instanceLocation !== "#") return `${at} is for plugins only`;
            return e.keywordLocation.includes("/allOf/0/")
                ? `has both "supersedes" and "engine": only a game's own plugin can stand in for others`
                : `has both "description" and "descriptionFile", it's one or the other`;
        case "type": {
            const type = /Expected "([^"]+)"/.exec(e.error)?.[1];
            return `${at} must be ${type === "integer" ? "a whole number" : type === "boolean" ? "true or false" : `a ${type ?? "different type"}`}`;
        }
        case "enum":
            return `${at} must be one of ${node.enum?.join(", ")}`;
        case "minimum":
            return `${at} must be at least ${node.minimum}`;
        case "minLength":
        case "maxLength":
            return `${at} must be ${node.minLength ?? 0}-${node.maxLength ?? "any"} characters`;
        case "minItems":
        case "maxItems":
        case "uniqueItems":
            return `${at} must be a list of ${node.minItems ?? 0}-${node.maxItems ?? "any"} different ones`;
        case "maxProperties":
            return `${at} can have up to ${node.maxProperties}`;
        case "pattern":
            return node.description ? `${at} doesn't fit. ${node.description}` : `${at} must match ${node.pattern}`;
        case "properties":
        case "items":
        case "allOf":
        case "if":
        case "then":
        case "$ref":
        case "additionalProperties":
        case "propertyNames":
            return null;
        default:
            return `${at}: ${e.error}`;
    }
}

/**
 * Checks a parsed manifest against the schema the hub uses (schemaUrl), fetched from it as this loads.
 * @returns {string[]} what's wrong, empty if nothing
 */
export function validateManifest(m) {
    if (typeof m !== "object" || m === null || Array.isArray(m)) return ["it must be an object"];
    // As it'd be in the file, where a field set to undefined isn't there
    const result = validator.validate(JSON.parse(JSON.stringify(m)));
    if (result.valid) return [];
    return [...new Set(result.errors.map((e) => plain(m, e)).filter((p) => p !== null))];
}