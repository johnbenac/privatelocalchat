"""Import just the selected fixture CA in the dedicated Chromium profile."""
import ctypes as c
from pathlib import Path
import sys

nss = c.CDLL("libnss3.so")
smime = c.CDLL("libsmime3.so")
ptr = c.c_void_p
char = c.c_char_p
integer = c.c_int

def fn(lib, name, result, *args):
    operation = getattr(lib, name)
    operation.restype = result
    operation.argtypes = args
    return operation

def checked(result):
    if result:
        error = fn(nss, "PORT_GetError", integer)()
        raise RuntimeError(f"NSS operation failed: {error}")

profile, pem = map(Path, sys.argv[1:])
if not str(profile).startswith("/media/Vivarium/browser-profiles/plc-t33-"):
    raise ValueError("Expected a disposable T33 Chromium profile")
checked(fn(nss, "NSS_InitReadWrite", integer, char)(f"sql:{profile}".encode()))
slot = fn(nss, "PK11_GetInternalKeySlot", ptr)()
if not slot:
    raise RuntimeError("Empty NSS slot")
if fn(nss, "PK11_NeedUserInit", integer, ptr)(slot):
    checked(fn(nss, "PK11_InitPin", integer, ptr, char, char)(slot, None, b""))
content = pem.read_bytes()
certificate = fn(smime, "CERT_DecodeCertFromPackage", ptr, char, integer)(content, len(content))
if not certificate:
    raise RuntimeError("Fixture CA could not be decoded")
checked(fn(nss, "PK11_ImportCert", integer, ptr, ptr, c.c_ulong, char, integer)(
    slot, certificate, 0, b"T33 fixture CA", 0
))
trust = (c.c_uint * 3)()
checked(fn(nss, "CERT_DecodeTrustString", integer, ptr, char)(trust, b"CT,,"))
database = fn(nss, "CERT_GetDefaultCertDB", ptr)()
checked(fn(nss, "CERT_ChangeCertTrust", integer, ptr, ptr, ptr)(database, certificate, trust))
fn(nss,"CERT_DestroyCertificate",None,ptr)(certificate)
fn(nss,"PK11_FreeSlot",None,ptr)(slot)
checked(fn(nss,"NSS_Shutdown",integer)())
