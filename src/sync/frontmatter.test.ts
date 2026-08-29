import { describe, expect, it } from 'vitest';
import { parseFrontmatter, serializeFrontmatter } from './frontmatter.ts';
import { plansRoot, slopkitRoot, specsRoot } from './paths.ts';

describe('paths', () => {
  it('nests plans and specs under .slopkit', () => {
    expect(slopkitRoot('/repo')).toBe('/repo/.slopkit');
    expect(plansRoot('/repo')).toBe('/repo/.slopkit/plans');
    expect(specsRoot('/repo')).toBe('/repo/.slopkit/specs');
  });
});

describe('frontmatter', () => {
  it('round-trips flat fields', () => {
    const md = serializeFrontmatter(
      { title: 'Hello', mr_iid: 12, status: 'status::draft' },
      'Body text\n',
    );
    const { frontmatter, body } = parseFrontmatter(md);
    expect(frontmatter.title).toBe('Hello');
    expect(frontmatter.mr_iid).toBe(12);
    expect(frontmatter.status).toBe('status::draft');
    expect(body).toBe('Body text\n');
  });

  it('returns empty frontmatter when missing', () => {
    const { frontmatter, body } = parseFrontmatter('# just a title\n');
    expect(frontmatter).toEqual({});
    expect(body).toBe('# just a title\n');
  });
});
