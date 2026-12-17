import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const skillNamePattern = /^[a-z0-9-]+\.md$/;

function findWorkspaceRoot(start: string): string {
  let directory = resolve(start);
  while (true) {
    if (existsSync(resolve(directory, "pnpm-workspace.yaml"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) throw new Error("Could not locate the Orbita workspace root.");
    directory = parent;
  }
}

function getSkillDirectory(): string {
  return resolve(findWorkspaceRoot(dirname(fileURLToPath(import.meta.url))), "skills");
}

export async function listSkills(): Promise<string[]> {
  const entries = await readdir(getSkillDirectory(), { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && skillNamePattern.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

export async function loadSkill(name: string): Promise<string> {
  if (!skillNamePattern.test(name)) throw new Error("Invalid skill filename.");
  return readFile(resolve(getSkillDirectory(), name), "utf8");
}

export async function buildAgentSystemPrompt(baseInstructions: string, skillFiles: string[]): Promise<string> {
  const skills = await Promise.all(skillFiles.map(async (name) => ({
    name,
    content: await loadSkill(name)
  })));
  return [
    baseInstructions.trim(),
    ...skills.map(({ name, content }) => `## Skill: ${name}\n\n${content.trim()}`)
  ].filter(Boolean).join("\n\n");
}
