import { describe, expect, it } from 'vitest';
import { sharedFile } from './shared-file';

describe('shared media downloads', () => {
  it('preserves a normal video name and normalizes codec parameters', () => {
    expect(sharedFile('Holiday cut.mp4', 'video/mp4; codecs=avc1')).toEqual({ name: 'Holiday cut.mp4', type: 'video/mp4' });
  });
  it('uses the media format for legacy names and defaults unknown data to a binary attachment', () => {
    expect(sharedFile('Folder/Final take.raw', 'video/webm').name).toBe('Final take.webm');
    expect(sharedFile('Draft', '')).toEqual({ name: 'Draft.bin', type: 'application/octet-stream' });
  });
});
