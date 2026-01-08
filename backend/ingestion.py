#!/usr/bin/env python3
# ═══════════════════════════════════════════════════════════════════════════
# PDF Ingestion Utilities
# Text extraction and chunking for PDF documents
# ═══════════════════════════════════════════════════════════════════════════

import io
import re
from dataclasses import dataclass
from typing import Optional

import pdfplumber


# ───────────────────────────────────────────────────────────────────────────────
# Types
# ───────────────────────────────────────────────────────────────────────────────

@dataclass
class PageText:
    page_num: int  # 1-indexed page number
    text:     str


@dataclass
class PdfChunk:
    text:       str
    page_start: int  # First page this chunk appears on (1-indexed)
    page_end:   int  # Last page this chunk appears on (1-indexed)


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


def extract_pdf_pages(pdf_bytes: bytes) -> list[PageText]:
    """Extract text content from a PDF file with page numbers.

    Args:
        pdf_bytes: Raw bytes of the PDF file

    Returns:
        List of PageText objects with page numbers (1-indexed)
    """
    pages = []

    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        for i, page in enumerate(pdf.pages):
            page_text = page.extract_text()
            if page_text:
                page_text = clean_pdf_text(page_text)
                pages.append(PageText(page_num=i + 1, text=page_text))

    return pages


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


# ───────────────────────────────────────────────────────────────────────────────
# Page-Aware Chunking
# ───────────────────────────────────────────────────────────────────────────────

def chunk_pdf_with_pages(
    pages:         list[PageText],
    chunk_size:    int = 1000,
    chunk_overlap: int = 200
) -> list[PdfChunk]:
    """Split PDF pages into chunks while tracking page numbers.

    Args:
        pages:         List of PageText objects from extract_pdf_pages
        chunk_size:    Target size for each chunk in characters
        chunk_overlap: Number of characters to overlap between chunks

    Returns:
        List of PdfChunk objects with page range information
    """
    if not pages:
        return []

    chunks = []
    current_text = ""
    current_page_start = pages[0].page_num
    current_page_end = pages[0].page_num

    for page in pages:
        page_text = page.text.strip()
        if not page_text:
            continue

        # ─────────────────────────────────────────────────────────────────
        # Check if adding this page exceeds chunk size
        # ─────────────────────────────────────────────────────────────────
        if len(current_text) + len(page_text) + 2 > chunk_size:
            # Save current chunk if exists
            if current_text:
                chunks.append(PdfChunk(
                    text=current_text.strip(),
                    page_start=current_page_start,
                    page_end=current_page_end
                ))

            # Start new chunk with overlap
            overlap = get_overlap_text(current_text, chunk_overlap)
            current_text = overlap + ("\n\n" if overlap else "") + page_text
            current_page_start = page.page_num
            current_page_end = page.page_num
        else:
            # Add to current chunk
            current_text += ("\n\n" if current_text else "") + page_text
            current_page_end = page.page_num

    # Don't forget the last chunk
    if current_text.strip():
        chunks.append(PdfChunk(
            text=current_text.strip(),
            page_start=current_page_start,
            page_end=current_page_end
        ))

    # ─────────────────────────────────────────────────────────────────────
    # Handle chunks that are still too large (split within page)
    # ─────────────────────────────────────────────────────────────────────
    final_chunks = []
    for chunk in chunks:
        if len(chunk.text) <= chunk_size:
            final_chunks.append(chunk)
        else:
            # Split large chunk while preserving page info
            sub_texts = split_large_text(chunk.text, chunk_size, chunk_overlap)
            for sub_text in sub_texts:
                final_chunks.append(PdfChunk(
                    text=sub_text,
                    page_start=chunk.page_start,
                    page_end=chunk.page_end
                ))

    return final_chunks


def split_large_text(
    text:          str,
    chunk_size:    int,
    chunk_overlap: int
) -> list[str]:
    """Split large text into smaller chunks with overlap."""
    if len(text) <= chunk_size:
        return [text]

    chunks = []
    sentences = split_into_sentences(text)
    current = ""

    for sentence in sentences:
        if len(current) + len(sentence) + 1 > chunk_size:
            if current:
                chunks.append(current.strip())
                current = get_overlap_text(current, chunk_overlap)
            current += (" " if current else "") + sentence
        else:
            current += (" " if current else "") + sentence

    if current.strip():
        chunks.append(current.strip())

    return chunks
