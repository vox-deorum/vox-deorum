/**
 * Inventory the DLL hooks that can reach the bridge and extract macro call details.
 * Use --summary-only to refresh the inventory without rewriting per-event files.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { join, extname, relative } from 'path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Configuration
const CIV5_DLL_PATH = fileURLToPath(new URL('../../../civ5-dll/', import.meta.url));
const GAMECORE_DIR = join(CIV5_DLL_PATH, 'CvGameCoreDLL_Expansion2');
const OUTPUT_DIR = fileURLToPath(new URL('.', import.meta.url));
const JSON_DIR = join(OUTPUT_DIR, 'json');

/** Inventory named calls by their wire names, then apply the DLL forwarding gates. */
export function buildHookSummary(civ5DllPath) {
    const gameCoreDir = join(civ5DllPath, 'CvGameCoreDLL_Expansion2');
    const readSource = name => readFileSync(join(gameCoreDir, name), 'utf8');
    const macros = new Map([...readSource('CustomMods.h').matchAll(/^\s*#define\s+GAMEEVENT_(\w+)\s+"([^"]+)"/gm)]
        .map(([, macro, name]) => [macro, name]));
    const blacklist = readSource('CvConnectionService.cpp').match(
        /^void CvConnectionService::ForwardGameEvent\([^\n]*\)\s*\{([\s\S]*?)eventBlacklist\[\]\s*=\s*\{([\s\S]*?)\};/m);
    if (!blacklist) throw new Error('Could not find eventBlacklist in CvConnectionService.cpp');
    const [, beforeBlacklist, blacklistEntries] = blacklist;
    const blacklisted = new Set([...blacklistEntries.matchAll(/^\s*"([^"]+)"/gm)].map(([, name]) => name));
    // Internal hooks can return by name before the blacklist's message processing.
    for (const [, name] of beforeBlacklist.matchAll(/^\s*if \(strcmp\(eventName, "([^"]+)"\) == 0\)\s*return;/gm)) {
        blacklisted.add(name);
    }
    const nativeSchemas = new Set([...readSource('CvConnectionSchema.cpp').matchAll(/schemas\["([^"]+)"\]/g)]
        .map(([, name]) => name));
    if (!macros.size || !blacklisted.size || !nativeSchemas.size) throw new Error('Could not read DLL event definitions');

    // Skip comments and string literals while looking for the three named call forms.
    const calls = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|\bGAMEEVENTINVOKE_HOOK\s*\(\s*GAMEEVENT_(\w+)|\bLuaSupport::CallHook\s*\(\s*[^,]+,\s*"([^"]+)"|\bForwardGameEvent\s*\(\s*"([^"]+)"|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;
    const counts = new Map();
    const filesCovered = [];
    const files = findFilesRecursively(gameCoreDir, ['.cpp', '.c', '.cc', '.cxx', '.h', '.hpp']);
    for (const file of files) {
        let found = false;
        for (const [, macro, lua, direct] of readFileSync(file, 'utf8').matchAll(calls)) {
            if (!macro && !lua && !direct) continue;
            const name = lua ?? direct ?? macros.get(macro);
            if (!name) throw new Error(`Could not resolve GAMEEVENT_${macro} in ${file}`);
            counts.set(name, (counts.get(name) ?? 0) + 1);
            found = true;
        }
        if (found) filesCovered.push(relative(civ5DllPath, file).replaceAll('\\', '/'));
    }
    if (!counts.size) throw new Error('No named game hooks found');
    const eventNames = [...counts.keys()].sort();
    const eligible = eventNames.filter(name => !blacklisted.has(name));
    return {
        totalReferences: [...counts.values()].reduce((total, count) => total + count, 0),
        totalUniqueEvents: eventNames.length,
        eventNames,
        forwarded: eligible.filter(name => nativeSchemas.has(name)),
        blacklisted: [...blacklisted].sort(),
        missingNativeSchema: eligible.filter(name => !nativeSchemas.has(name)),
        filesCovered: filesCovered.sort(),
        topEvents: eventNames.map(name => ({ name, count: counts.get(name) }))
            .sort((a, b) => b.count - a.count).slice(0, 10),
    };
}

function ensureOutputDir() {
    if (!existsSync(OUTPUT_DIR)) {
        mkdirSync(OUTPUT_DIR, { recursive: true });
        console.log(`Created output directory: ${OUTPUT_DIR}`);
    }
    if (!existsSync(JSON_DIR)) {
        mkdirSync(JSON_DIR, { recursive: true });
        console.log(`Created JSON directory: ${JSON_DIR}`);
    }
}

function findFilesRecursively(dir, extensions = ['.cpp', '.c', '.cc', '.cxx']) {
    const files = [];
    
    function traverseDirectory(currentDir) {
        try {
            const items = readdirSync(currentDir, { withFileTypes: true });
            
            for (const item of items) {
                const fullPath = join(currentDir, item.name);
                
                if (item.isDirectory()) {
                    // Skip common directories that won't contain relevant source files
                    if (!['node_modules', '.git', '.vs', 'build', 'Debug', 'Release'].includes(item.name)) {
                        traverseDirectory(fullPath);
                    }
                } else if (item.isFile()) {
                    const ext = extname(item.name).toLowerCase();
                    if (extensions.includes(ext)) {
                        files.push(fullPath);
                    }
                }
            }
        } catch (error) {
            throw new Error(`Cannot read directory ${currentDir}`, { cause: error });
        }
    }
    
    traverseDirectory(dir);
    return files;
}

/** Parse top-level hook arguments from the macro call starting at startIdx. */
function parseHookArgs(line, startIdx) {
    const openParenIdx = line.indexOf('(', startIdx);
    if (openParenIdx === -1) return [];
    let depth = 0;
    let closeParenIdx = -1;
    for (let i = openParenIdx; i < line.length; i++) {
        if (line[i] === '(') depth++;
        else if (line[i] === ')' && --depth === 0) {
            closeParenIdx = i;
            break;
        }
    }
    if (closeParenIdx === -1) return [];
    const argsOnly = line.substring(openParenIdx + 1, closeParenIdx)
        .match(/GAMEEVENT_[A-Za-z]+\s*(?:,\s*(.+))?$/)?.[1];
    if (!argsOnly) return [];
    const args = [];
    let currentArg = '';
    depth = 0;
    for (const char of argsOnly) {
        if (char === '(' || char === '[' || char === '{') depth++;
        else if (char === ')' || char === ']' || char === '}') depth--;
        if (char === ',' && depth === 0) {
            if (currentArg.trim()) args.push(currentArg.trim());
            currentArg = '';
        } else {
            currentArg += char;
        }
    }
    if (currentArg.trim()) args.push(currentArg.trim());
    return args;
}

/** Find GAMEEVENTINVOKE_HOOK lines and extract their names and arguments. */
function searchFileForGameEventHooks(filePath) {
    const references = [];
    try {
        const lines = readFileSync(filePath, 'utf8').split('\n');
        lines.forEach((line, index) => {
            const startIdx = line.indexOf('GAMEEVENTINVOKE_HOOK');
            if (startIdx === -1) return;
            references.push({
                file: filePath.replace(/\\/g, '/').replace(/^.*civ5-dll\//, ''),
                line: index + 1,
                content: line.trim(),
                eventName: line.match(/GAMEEVENTINVOKE_HOOK\(\s*GAMEEVENT_([A-Za-z]+)/)?.[1] ?? null,
                args: parseHookArgs(line, startIdx),
            });
        });
    } catch (error) {
        console.warn(`Warning: Cannot read file ${filePath}: ${error.message}`);
    }
    return references;
}

function extractGameEventHookReferences() {
    console.log('Extracting GAMEEVENTINVOKE_HOOK references...');
    
    if (!existsSync(GAMECORE_DIR)) {
        console.error(`Error: Directory not found: ${GAMECORE_DIR}`);
        return [];
    }
    
    console.log(`Searching for C++ files in: ${GAMECORE_DIR}`);
    const cppFiles = findFilesRecursively(GAMECORE_DIR);
    console.log(`Found ${cppFiles.length} C++ files to search`);
    
    const references = [];
    
    cppFiles.forEach((filePath, index) => {
        if ((index + 1) % 50 === 0) {
            console.log(`Processing file ${index + 1}/${cppFiles.length}...`);
        }
        
        references.push(...searchFileForGameEventHooks(filePath));
    });
    
    console.log(`Found ${references.length} GAMEEVENTINVOKE_HOOK references in ${cppFiles.length} files`);
    return references;
}

/** Preserve the detailed per-event macro references for documentation work. */
function saveResults(eventMap) {
    eventMap.forEach((refs, eventName) => {
        const eventData = {
            eventName: eventName,
            generatedAt: new Date().toISOString(),
            occurrences: refs.length,
            references: refs
        };
        
        const eventFile = join(JSON_DIR, `${eventName}.json`);
        writeFileSync(eventFile, JSON.stringify(eventData, null, 2));
    });
    console.log(`Saved ${eventMap.size} individual event files to ${JSON_DIR}/`);
}

/** Write the inventory, and optionally refresh the detailed macro references. */
function main() {
    const summary = buildHookSummary(CIV5_DLL_PATH);
    const summaryFile = join(OUTPUT_DIR, 'game-events-summary.json');
    writeFileSync(summaryFile, JSON.stringify(summary, null, 2) + '\n');
    process.stdout.write(`Saved ${summary.totalUniqueEvents} named hooks (${summary.forwarded.length} forwarded) to ${summaryFile}\n`);
    if (process.argv.includes('--summary-only')) return;
    console.log('Starting GAMEEVENTINVOKE_HOOK extraction...');
    console.log(`Searching in: ${CIV5_DLL_PATH}`);
    console.log(`Output directory: ${OUTPUT_DIR}`);
    
    ensureOutputDir();
    
    const references = extractGameEventHookReferences();
    if (references.length === 0) {
        console.log('No GAMEEVENTINVOKE_HOOK references found.');
        return;
    }
    
    const eventMap = Map.groupBy(references.filter(ref => ref.eventName), ref => ref.eventName);
    saveResults(eventMap);
    
    console.log('\n=== EXTRACTION COMPLETE ===');
    console.log(`Found ${references.length} GAMEEVENTINVOKE_HOOK references`);
    console.log(`Found ${eventMap.size} unique event names`);
    console.log(`Files generated:`);
    console.log(`  - ${eventMap.size} individual event files in ${JSON_DIR}/`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
