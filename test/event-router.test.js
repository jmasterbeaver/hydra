import { describe, it, expect } from 'vitest';
import {
  routeByKind, isInternal, isExternal,
  toExternalKind, toInternalKind, KIND_MAP,
} from '../src/event-router.js';

describe('event-router', () => {
  describe('routeByKind', () => {
    it('routes kind 20xxx as internal', () => {
      expect(routeByKind(20001)).toBe('internal');
      expect(routeByKind(20010)).toBe('internal');
      expect(routeByKind(20030)).toBe('internal');
      expect(routeByKind(29999)).toBe('internal');
    });

    it('routes kind 30xxx as external', () => {
      expect(routeByKind(30001)).toBe('external');
      expect(routeByKind(30010)).toBe('external');
      expect(routeByKind(30011)).toBe('external');
      expect(routeByKind(39999)).toBe('external');
    });

    it('routes standard kinds as both', () => {
      expect(routeByKind(0)).toBe('both');
      expect(routeByKind(1)).toBe('both');
      expect(routeByKind(4)).toBe('both');
      expect(routeByKind(19999)).toBe('both');
      expect(routeByKind(40000)).toBe('both');
    });
  });

  describe('isInternal / isExternal', () => {
    it('identifies internal kinds', () => {
      expect(isInternal(20001)).toBe(true);
      expect(isInternal(30001)).toBe(false);
      expect(isInternal(1)).toBe(false);
    });

    it('identifies external kinds', () => {
      expect(isExternal(30001)).toBe(true);
      expect(isExternal(20001)).toBe(false);
      expect(isExternal(1)).toBe(false);
    });
  });

  describe('kind mapping', () => {
    it('maps internal to external', () => {
      expect(toExternalKind(20001)).toBe(30001);
      expect(toExternalKind(20010)).toBe(30010);
      expect(toExternalKind(20030)).toBe(30030);
    });

    it('maps external to internal', () => {
      expect(toInternalKind(30001)).toBe(20001);
      expect(toInternalKind(30010)).toBe(20010);
    });

    it('passes through non-ranged kinds', () => {
      expect(toExternalKind(0)).toBe(0);
      expect(toExternalKind(1)).toBe(1);
      expect(toInternalKind(4)).toBe(4);
    });

    it('KIND_MAP has all expected mappings', () => {
      expect(KIND_MAP[20001]).toBe(30001);
      expect(KIND_MAP[20010]).toBe(30010);
      expect(KIND_MAP[20030]).toBe(30030);
    });
  });
});
