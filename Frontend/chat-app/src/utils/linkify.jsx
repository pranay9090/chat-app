import { Fragment } from 'react';

const URL_SPLIT_REGEX = /(https?:\/\/[^\s<]+|www\.[^\s<]+)/gi;
const URL_START_REGEX = /^(https?:\/\/|www\.)/i;
const TRAILING_PUNCT_REGEX = /^(.*?)([.,!?;:)\]}]+)$/;

// Convert http/https and www URLs into safe clickable links
export const renderMessageText = (text, formatPlain) => {
  if (!text) return [];

  const parts = text.split(URL_SPLIT_REGEX);
  const nodes = [];

  parts.forEach((part, idx) => {
    if (!part) return;

    const isMatch = idx % 2 === 1 && URL_START_REGEX.test(part);
    if (!isMatch) {
      nodes.push(
        <Fragment key={`txt-${idx}`}>
          {formatPlain ? formatPlain(part) : part}
        </Fragment>
      );
      return;
    }

    const match = part.match(TRAILING_PUNCT_REGEX);
    const cleanUrl = match ? match[1] : part;
    const trailing = match ? match[2] : '';

    if (!cleanUrl || !URL_START_REGEX.test(cleanUrl)) {
      nodes.push(
        <Fragment key={`txt-${idx}`}>
          {formatPlain ? formatPlain(part) : part}
        </Fragment>
      );
      return;
    }

    const href = /^www\./i.test(cleanUrl) ? `https://${cleanUrl}` : cleanUrl;
    if (!/^https?:\/\//i.test(href)) {
      nodes.push(
        <Fragment key={`txt-${idx}`}>
          {formatPlain ? formatPlain(part) : part}
        </Fragment>
      );
      return;
    }

    nodes.push(
      <a
        key={`link-${idx}`}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="message-link"
        onClick={(e) => e.stopPropagation()}
      >
        {cleanUrl}
      </a>
    );

    if (trailing) {
      nodes.push(
        <Fragment key={`trail-${idx}`}>
          {formatPlain ? formatPlain(trailing) : trailing}
        </Fragment>
      );
    }
  });

  return nodes;
};
