#!/usr/bin/env -S deno run --allow-read --allow-write --allow-env --allow-run

import { join, relative, resolve } from '@std/path';
import { ensureDir, walk } from '@std/fs';

const TEMPLATE_VERSION = 'main';

interface ScaffoldingOptions {
  projectName: string;
  projectDescription?: string;
  outputDir?: string;
  opencodeModel?: string;
  opencodeProvider?: string;
  visibility?: 'public' | 'private' | 'internal';
  createGitLabProject?: boolean;
}

async function runCommand(
  command: string[],
  cwd?: string,
): Promise<{ success: boolean; output: string }> {
  const process = new Deno.Command(command[0], {
    args: command.slice(1),
    cwd,
    stdout: 'piped',
    stderr: 'piped',
  });

  const result = await process.output();
  const output = new TextDecoder().decode(result.stdout);
  const error = new TextDecoder().decode(result.stderr);

  if (!result.success) {
    return { success: false, output: error || output };
  }

  return { success: true, output };
}

async function scaffoldProject(options: ScaffoldingOptions): Promise<void> {
  const projectName = options.projectName;
  const outputDir = options.outputDir || projectName;
  const projectDir = resolve(Deno.cwd(), outputDir);
  const scriptDir = new URL('.', import.meta.url).pathname;
  const templateDir = join(scriptDir, 'project-template');

  console.log(`\n=== Scaffolding project: ${projectName} ===`);
  console.log(`Output directory: ${projectDir}`);

  await ensureDir(projectDir);

  console.log('\n[1/5] Copying template files...');
  for await (const entry of walk(templateDir, { includeFiles: true, includeDirs: false })) {
    const relativePath = relative(templateDir, entry.path);
    const targetPath = join(projectDir, relativePath);
    const targetDir = join(targetPath, '..');

    await ensureDir(targetDir);

    let content = await Deno.readTextFile(entry.path);

    if (entry.path.endsWith('gitlab-agency.config.ts')) {
      content = content.replace(/{{PROJECT_NAME}}/g, projectName);
      content = content.replace(
        /{{PROJECT_DESCRIPTION}}/g,
        (options.projectDescription || '').replace(/'/g, "\\'"),
      );
      if (options.opencodeModel) {
        content = content.replace(/model: '[^']+',/, `model: '${options.opencodeModel}',`);
      }
      if (options.opencodeProvider) {
        content = content.replace(/provider: '[^']+',/, `provider: '${options.opencodeProvider}',`);
      }
    } else if (entry.path.endsWith('.gitlab-ci.yml')) {
      content = content.replace(/\$\{TEMPLATE_VERSION\}/g, TEMPLATE_VERSION);
    } else if (entry.path.endsWith('README.md')) {
      content = content.replace(/{{PROJECT_NAME}}/g, projectName);
      content = content.replace(/{{PROJECT_DESCRIPTION}}/g, options.projectDescription || '');
    }

    await Deno.writeTextFile(targetPath, content);
  }

  await ensureDir(join(projectDir, 'artifacts'));

  console.log('[2/5] Initializing git repository...');

  const gitInit = await runCommand(['git', 'init'], projectDir);
  if (!gitInit.success) {
    console.error('Failed to initialize git repository:', gitInit.output);
    return;
  }

  await runCommand(['git', 'branch', '-M', 'main'], projectDir);

  const gitAdd = await runCommand(['git', 'add', '.'], projectDir);
  if (!gitAdd.success) {
    console.error('Failed to add files to git:', gitAdd.output);
    return;
  }

  const gitCommit = await runCommand(['git', 'commit', '-m', 'Initial commit'], projectDir);
  if (!gitCommit.success) {
    console.error('Failed to create initial commit:', gitCommit.output);
    return;
  }

  if (options.createGitLabProject !== false) {
    console.log('\n[3/5] Creating GitLab project...');

    const glabCheck = await runCommand(['glab', 'version']);
    if (!glabCheck.success) {
      console.log('⚠️  glab CLI not found. Skipping GitLab project creation.');
      console.log('\nTo create the GitLab project:');
      console.log(`  cd ${outputDir}`);
      console.log(`  glab repo create ${projectName} --private`);
      console.log(`  git push -u origin main`);
    } else {
      const glabArgs = [
        'repo',
        'create',
        projectName,
        '--name',
        projectName,
        '--private',
      ];

      if (options.projectDescription) {
        glabArgs.push('--description', options.projectDescription);
      }

      const glabResult = await runCommand(['glab', ...glabArgs], projectDir);

      if (glabResult.success) {
        console.log('✅ GitLab project created successfully!');

        const pushResult = await runCommand(['git', 'push', '-u', 'origin', 'main'], projectDir);

        if (pushResult.success) {
          console.log('✅ Pushed initial commit to GitLab.');
        } else {
          console.log('⚠️  Push failed. Run manually: git push -u origin main');
        }
      } else {
        console.log('⚠️  GitLab project creation failed:', glabResult.output);
        console.log('\nTo create manually:');
        console.log(`  cd ${outputDir}`);
        console.log(`  glab repo create ${projectName} --private`);
        console.log(`  git push -u origin main`);
      }
    }
  } else {
    console.log('[3/5] Skipping GitLab project creation (--no-create)');
  }

  console.log('\n=== Project scaffolded successfully! ===');
  console.log(`\nProject directory: ${projectDir}`);

  if (!options.createGitLabProject) {
    console.log(`\nTo create the GitLab project:`);
    console.log(`  cd ${outputDir}`);
    console.log(`  glab repo create ${projectName} --private`);
    console.log(`  git push -u origin main`);
  }

  console.log(`\nNext steps:`);
  console.log(`  1. Configure OPENCODE_API_KEY in GitLab CI/CD variables`);
  console.log(`  2. Run the "brainstorm" CI job to start`);
}

async function main() {
  const args = Deno.args;

  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    console.log(`
gitlab-agency - Scaffold AI-agent-driven GitLab projects

Usage:
  ./setup.ts <project-name> [options]
  deno task setup <project-name> [options]

Options:
  --description, -d       Project description
  --output, -o            Output directory (default: project name)
  --model, -m             OpenCode model (default: claude-3-5-sonnet-20241022)
  --provider, -p          OpenCode provider (default: anthropic)
  --visibility, -v        Project visibility: public, private, internal (default: private)
  --no-create             Skip GitLab project creation

Examples:
  ./setup.ts my-project
  ./setup.ts my-project --description "A cool project"
  ./setup.ts my-project --visibility public
  ./setup.ts my-project --no-create
`);
    Deno.exit(0);
  }

  const options: ScaffoldingOptions = {
    projectName: args[0],
    createGitLabProject: true,
  };

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--description' || arg === '-d') {
      options.projectDescription = args[++i];
    } else if (arg === '--output' || arg === '-o') {
      options.outputDir = args[++i];
    } else if (arg === '--model' || arg === '-m') {
      options.opencodeModel = args[++i];
    } else if (arg === '--provider' || arg === '-p') {
      options.opencodeProvider = args[++i];
    } else if (arg === '--visibility' || arg === '-v') {
      options.visibility = args[++i] as 'public' | 'private' | 'internal';
    } else if (arg === '--no-create') {
      options.createGitLabProject = false;
    }
  }

  if (!options.projectName) {
    console.error('Error: Project name is required');
    Deno.exit(1);
  }

  await scaffoldProject(options);
}

if (import.meta.main) {
  main();
}
