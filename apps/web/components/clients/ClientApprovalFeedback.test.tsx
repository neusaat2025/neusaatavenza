import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {ClientApprovalFeedback} from './ClientApprovalFeedback';
it('announces completed approval as status rather than a red error',()=>{
  const html=renderToStaticMarkup(<ClientApprovalFeedback message="Client approved." />);
  expect(html).toContain('role="status"');expect(html).toContain('Client approved.');
  expect(html).not.toContain('role="alert"');expect(html).not.toContain('--pr-danger');
});
it('keeps real failures visibly distinct and hides an older success message',()=>{
  const html=renderToStaticMarkup(<ClientApprovalFeedback error="Network request failed" message="Client approved." />);
  expect(html).toContain('role="alert"');expect(html).toContain('--pr-danger');
  expect(html).not.toContain('Client approved.');
});
it('renders no notice before an action has a result',()=>{
  expect(renderToStaticMarkup(<ClientApprovalFeedback />)).toBe('');
});
