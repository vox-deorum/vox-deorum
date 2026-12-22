#!/usr/bin/env node
/**
 * Script to extract all LuaSupport::CallHook references from civ5-dll directory
 * Saves results as JSON files in mcp-server/docs/events/
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { join, extname, resolve } from 'path';

// Configuration
const CIV5_DLL_PATH = '../../../civ5-dll';
const OUTPUT_DIR = './';
const JSON_DIR = './json';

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

function findFilesRecursively(dir) {
    const files = [];
    const extensions = ['.cpp', '.c', '.cc', '.cxx'];
    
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
                } else if (item.isFile() && extensions.includes(extname(item.name).toLowerCase())) {
                    files.push(fullPath);
                }
            }
        } catch (error) {
            console.warn(`Warning: Cannot read directory ${currentDir}: ${error.message}`);
        }
    }
    
    traverseDirectory(dir);
    return files;
}

function searchFileForCallHooks(filePath) {
    const references = [];
    
    try {
        const content = readFileSync(filePath, 'utf8');
        const lines = content.split('\n');
        
        lines.forEach((line, index) => {
            if (!line.includes('LuaSupport::CallHook')) return;
            
            const eventNameMatch = line.match(/CallHook\([^,]+,\s*"([^"]+)"/);
            const eventName = eventNameMatch ? eventNameMatch[1] : null;
            
            const argLines = [];
            let searchIndex = index - 1;
            let bracketDepth = 0;
            let foundArgSetup = false;
            
            while (searchIndex >= 0 && searchIndex >= index - 50) { // Limit search to 50 lines back
                const trimmedLine = lines[searchIndex].trim();
                
                if (trimmedLine === '}' && !foundArgSetup) {
                    bracketDepth++;
                    if (bracketDepth > 2) break; // Stop if we've gone too deep
                }
                
                if (trimmedLine === '{') {
                    bracketDepth--;
                    if (bracketDepth < 0) break; // We've gone outside the current scope
                }
                
                if (trimmedLine.includes('args->')) {
                    foundArgSetup = true;
                    argLines.unshift({
                        line: searchIndex + 1,
                        content: trimmedLine
                    });
                } else if (foundArgSetup && (trimmedLine.includes('CvLuaArgsHandle args') || (!trimmedLine.includes('{') && !trimmedLine.includes('}')))) {
                    break;
                }
                
                searchIndex--;
            }
            
            references.push({
                file: filePath.replace(/\\/g, '/').replace(/^.*civ5-dll\//, ''),
                line: index + 1,
                content: line.trim(),
                eventName: eventName,
                args: argLines
            });
        });
    } catch (error) {
        console.warn(`Warning: Cannot read file ${filePath}: ${error.message}`);
    }
    
    return references;
}

function extractCallHookReferences() {
    console.log('Extracting LuaSupport::CallHook references...');
    
    const civ5DllDir = resolve(CIV5_DLL_PATH);
    
    if (!existsSync(civ5DllDir)) {
        console.error(`Error: Directory not found: ${civ5DllDir}`);
        return [];
    }
    
    console.log(`Searching for C++ files in: ${civ5DllDir}`);
    const cppFiles = findFilesRecursively(civ5DllDir);
    console.log(`Found ${cppFiles.length} C++ files to search`);
    
    const references = [];
    
    cppFiles.forEach((filePath, index) => {
        if ((index + 1) % 50 === 0) {
            console.log(`Processing file ${index + 1}/${cppFiles.length}...`);
        }
        
        references.push(...searchFileForCallHooks(filePath));
    });
    
    console.log(`Found ${references.length} CallHook references in ${cppFiles.length} files`);
    return references;
}

function saveResults(references, eventMap) {
    // Save individual event files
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
    
    // Create a summary file
    const summaryFile = join(OUTPUT_DIR, 'lua-events-summary.json');
    const summary = {
        generatedAt: new Date().toISOString(),
        totalReferences: references.length,
        totalUniqueEvents: eventMap.size,
        eventNames: Array.from(eventMap.keys()).sort(),
        filesCovered: [...new Set(references.map(ref => ref.file))].sort(),
        topEvents: Array.from(eventMap.entries())
            .sort((a, b) => b[1].length - a[1].length)
            .slice(0, 10)
            .map(([name, refs]) => ({ name, count: refs.length }))
    };
    
    writeFileSync(summaryFile, JSON.stringify(summary, null, 2));
    console.log(`Saved summary to ${summaryFile}`);
    
    return {
        summaryFile,
        summary
    };
}

function main() {
    console.log('Starting LuaSupport::CallHook extraction...');
    console.log(`Searching in: ${CIV5_DLL_PATH}`);
    console.log(`Output directory: ${OUTPUT_DIR}`);
    
    ensureOutputDir();
    
    const references = extractCallHookReferences();
    if (references.length === 0) {
        console.log('No CallHook references found.');
        return;
    }
    
    const eventMap = Map.groupBy(references.filter(ref => ref.eventName), ref => ref.eventName);
    const results = saveResults(references, eventMap);
    
    console.log('\n=== EXTRACTION COMPLETE ===');
    console.log(`Found ${references.length} CallHook references`);
    console.log(`Found ${eventMap.size} unique event names`);
    console.log(`Files generated:`);
    console.log(`  - ${eventMap.size} individual event files in ${JSON_DIR}/`);
    console.log(`  - ${results.summaryFile}`);
    
    console.log('\nTop events by frequency:');
    results.summary.topEvents.forEach(event => {
        console.log(`  ${event.name}: ${event.count} occurrences`);
    });
}

main();