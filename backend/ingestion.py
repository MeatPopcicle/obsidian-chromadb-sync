#!/usr/bin/env python3
# ═══════════════════════════════════════════════════════════════════════════
# PDF Ingestion Utilities
# Text extraction and chunking for PDF documents
# ═══════════════════════════════════════════════════════════════════════════

import io
import re
from typing import Optional

import pdfplumber


# ───────────────────────────────────────────────────────────────────────────────
# PDF Text Extraction
# ───────────────────────────────────────────────────────────────────────────────

def extract_pdf_text(pdf_bytes: bytes) -> str:
    """Extract text content from a PDF file.

    Args:
        pdf_bytes: Raw bytes of the PDF file

    Returns:
        Extracted text with pages separated by double newlines
    """
    text_parts = []

    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        for page in pdf.pages:
            page_text = page.extract_text()
            if page_text:
                # Clean up common PDF extraction artifacts
                page_text = clean_pdf_text(page_text)
                text_parts.append(page_text)

    return "\n\n".join(text_parts)


def clean_pdf_text(text: str) -> str:
    """Clean common artifacts from PDF-extracted text.

    Args:
        text: Raw extracted text from PDF

    Returns:
        Cleaned text
    """
    # ─────────────────────────────────────────────────────────────────
    # Fix common ligature issues
    # ─────────────────────────────────────────────────────────────────
    ligatures = {
        'ﬁ': 'fi',
        'ﬂ': 'fl',
        'ﬀ': 'ff',
        'ﬃ': 'ffi',
        'ﬄ': 'ffl',
    }
    for lig, replacement in ligatures.items():
        text = text.replace(lig, replacement)

    # ─────────────────────────────────────────────────────────────────
    # Normalize whitespace
    # ─────────────────────────────────────────────────────────────────
    # Replace multiple spaces with single space
    text = re.sub(r'[ \t]+', ' ', text)

    # Normalize line endings
    text = text.replace('\r\n', '\n').replace('\r', '\n')

    # Remove excessive blank lines (more than 2 consecutive)
    text = re.sub(r'\n{3,}', '\n\n', text)

    # ─────────────────────────────────────────────────────────────────
    # Fix hyphenation at line breaks
    # ─────────────────────────────────────────────────────────────────
    # Join words split across lines with hyphen
    text = re.sub(r'-\n([a-z])', r'\1', text)

    return text.strip()


# ───────────────────────────────────────────────────────────────────────────────
# Text Chunking
# ───────────────────────────────────────────────────────────────────────────────

def chunk_text(
    text:         str,
    chunk_size:   int = 1000,
    chunk_overlap: int = 200
) -> list[str]:
    """Split text into overlapping chunks.

    Uses paragraph boundaries when possible, falling back to
    sentence boundaries for large paragraphs.

    Args:
        text:          Text to chunk
        chunk_size:    Target size for each chunk in characters
        chunk_overlap: Number of characters to overlap between chunks

    Returns:
        List of text chunks
    """
    if not text.strip():
        return []

    # If text is smaller than chunk size, return as single chunk
    if len(text) <= chunk_size:
        return [text.strip()]

    chunks = []

    # ─────────────────────────────────────────────────────────────────
    # Split into paragraphs first
    # ─────────────────────────────────────────────────────────────────
    paragraphs = re.split(r'\n\n+', text)

    current_chunk = ""

    for para in paragraphs:
        para = para.strip()
        if not para:
            continue

        # ─────────────────────────────────────────────────────────────
        # Handle paragraphs larger than chunk size
        # ─────────────────────────────────────────────────────────────
        if len(para) > chunk_size:
            # Save current chunk if exists
            if current_chunk:
                chunks.append(current_chunk.strip())
                current_chunk = ""

            # Split large paragraph by sentences
            sentences = split_into_sentences(para)
            for sentence in sentences:
                if len(current_chunk) + len(sentence) + 1 > chunk_size:
                    if current_chunk:
                        chunks.append(current_chunk.strip())
                        # Start new chunk with overlap from previous
                        current_chunk = get_overlap_text(current_chunk, chunk_overlap)
                    current_chunk += (" " if current_chunk else "") + sentence
                else:
                    current_chunk += (" " if current_chunk else "") + sentence

        # ─────────────────────────────────────────────────────────────
        # Normal paragraph handling
        # ─────────────────────────────────────────────────────────────
        elif len(current_chunk) + len(para) + 2 > chunk_size:
            # Adding this paragraph would exceed limit
            chunks.append(current_chunk.strip())
            # Start new chunk with overlap
            current_chunk = get_overlap_text(current_chunk, chunk_overlap) + "\n\n" + para
        else:
            current_chunk += ("\n\n" if current_chunk else "") + para

    # Don't forget the last chunk
    if current_chunk.strip():
        chunks.append(current_chunk.strip())

    return chunks


def split_into_sentences(text: str) -> list[str]:
    """Split text into sentences.

    Args:
        text: Text to split

    Returns:
        List of sentences
    """
    # Split on sentence-ending punctuation followed by space or newline
    sentences = re.split(r'(?<=[.!?])\s+', text)
    return [s.strip() for s in sentences if s.strip()]


def get_overlap_text(text: str, overlap_size: int) -> str:
    """Get the last `overlap_size` characters from text, breaking at word boundary.

    Args:
        text:         Source text
        overlap_size: Target overlap size in characters

    Returns:
        Overlap text starting at a word boundary
    """
    if len(text) <= overlap_size:
        return text

    # Take last `overlap_size` characters
    overlap = text[-overlap_size:]

    # Find first word boundary (space) and start from there
    first_space = overlap.find(' ')
    if first_space > 0:
        overlap = overlap[first_space + 1:]

    return overlap.strip()
