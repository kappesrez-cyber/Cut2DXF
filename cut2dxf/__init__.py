"""Cut2DXF — конвертер PNG/PDF/SVG/DXF в DXF для лазерной резки и CAD."""
from .converter import Options, Result, SUPPORTED_EXT, convert_bytes, convert_file

__all__ = ["Options", "Result", "SUPPORTED_EXT", "convert_bytes", "convert_file"]
__version__ = "0.1.0"
