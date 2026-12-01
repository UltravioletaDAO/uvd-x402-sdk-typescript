#!/usr/bin/env python3
"""Cross-language conformance AGENT — Python side.

A thin, dumb adapter: it reads ONE JSON request on stdin, calls the public
``uvd_x402_sdk.erc8128`` API, and writes ONE JSON response on stdout. It holds
no expectations and asserts nothing — the driver
(``cross-language-conformance.mjs``) owns every comparison, so neither side can
grade its own homework.

It imports the INSTALLED package. Point it at a source checkout with
``PYTHONPATH=<repo>/src`` (what ``pip install -e .`` gives you). If the import
fails the agent EXITS 1 with the fix — it never skips, and it never falls back
to a different copy of the SDK. That silent fallback is the failure mode this
whole harness exists to remove.

The signing key is the synthetic public test key from the F3-1 fixture (a key
that never held funds). No secret is read, written or printed.

Protocol
    stdin   {"op":"describe"}
            {"op":"sign","cases":[{id,method,url,body,nonce,chainId,profile,now}]}
            {"op":"verify","cases":[{id,method,url,body,headers,policy,authority,now}]}
            {"op":"build_envelope","cases":[{id,marker,scheme,payloadNetwork,
                                             requirementsNetwork,pin,payload,requirements,
                                             payloadV2?}]}
    stdout  {"runtime":"python", ...}   exit 0
            {"error":"…"}               exit 1
            {"op":"price_network","cases":[{id,network,amount,payTo}]}
            {"op":"sign_lifecycle","cases":[{id,action,paymentInfo,payer,amount,
                                             chainId,deadline,nonce,privateKey}]}
            {"op":"sign_typed_data_text","cases":[{id,typedData,privateKey}]}
            {"op":"usdc_domains"}
            {"op":"escrow_pre_auth","cases":[{id,network,networkConfig,receiver,
                                              amountAtomic,privateKey}]}
            {"op":"canonical_salt","cases":[{id,input:{type,value?,hex?}}]}
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import sys
from decimal import Decimal


def die(message: str) -> "None":
    sys.stdout.write(json.dumps({"error": message}))
    sys.stdout.flush()
    raise SystemExit(1)


try:
    from uvd_x402_sdk.erc8128 import (
        CONFORMANCE_SHA256,
        POLICY_PRESETS,
        WIRE_CONTRACT_VERSION,
        VerifiableRequest,
        load_vectors,
        policy_from_preset,
        preset_as_data,
        run_conformance,
        sign_request,
        vector_bytes,
        verify_request,
    )
    from uvd_x402_sdk.wallet import EnvKeyAdapter
except Exception as exc:  # noqa: BLE001 - the message IS the product here
    die(
        "the Python SDK could not be imported: "
        f"{type(exc).__name__}: {exc}. "
        "Install it (`pip install -e .` in uvd-x402-sdk-python, with the "
        "[signer] extra) or set PYTHONPATH=<repo>/src. This agent does NOT "
        "skip."
    )


class _FirstUseStore:
    """First-use-wins, per verify case. A shared store would report every case
    after the first as a replay, because the vectors all carry one nonce."""

    def __init__(self) -> None:
        self._seen = set()

    def consume(self, nonce, *, wallet, chain_id, **_):
        key = (nonce, wallet, chain_id)
        if key in self._seen:
            return "replayed"
        self._seen.add(key)
        return "ok"


def describe():
    # The package's OWN conformance runner, reduced to the fields both
    # languages spell the same way. The driver compares these two summaries:
    # the runners read one byte-identical file, so a different `total` means
    # one of them is not checking something the other is — which is exactly how
    # Python ran 67 checks against TypeScript's 62 with nothing going red.
    report = run_conformance()
    return {
        "runtime": "python",
        "wire_contract_version": WIRE_CONTRACT_VERSION,
        # The map the package EXPORTS…
        "conformance_sha256": dict(CONFORMANCE_SHA256),
        # …and the hash of the bytes it actually ships, computed here.
        "computed_sha256": {
            gen: hashlib.sha256(vector_bytes(gen)).hexdigest() for gen in ("f3-1", "f3-3")
        },
        "conformance": {
            "ok": report.ok,
            "passed": report.passed,
            "total": report.total,
            "failed_count": len(report.failed),
            "failed": [json.dumps(f, default=str) for f in report.failed[:5]],
        },
        "presets": {name: preset_as_data(name) for name in POLICY_PRESETS},
        "frozen_address": load_vectors("f3-1")["frozen"]["address"],
    }


def sign(cases):
    # Synthetic public test key from the shipped F3-1 fixture; never inlined.
    frozen = load_vectors("f3-1")["frozen"]
    wallet = EnvKeyAdapter(private_key="0x" + frozen["private_key"])
    results = []
    for case in cases:
        headers = sign_request(
            wallet,
            method=case["method"],
            url=case["url"],
            body=case.get("body"),
            nonce=case["nonce"],
            chain_id=case["chainId"],
            profile=case["profile"],
            now=(lambda value=case["now"]: value),
        )
        results.append({"id": case["id"], "headers": headers})
    return {"runtime": "python", "results": results}


async def _verify_one(case):
    headers = {
        "Signature": case["headers"]["Signature"],
        "Signature-Input": case["headers"]["Signature-Input"],
    }
    if case["headers"].get("Content-Digest"):
        headers["Content-Digest"] = case["headers"]["Content-Digest"]

    raw_body = None
    if case.get("body") is not None:
        raw_body = case["body"].encode("utf-8")
        headers["Content-Length"] = str(len(raw_body))

    policy = policy_from_preset(
        case["policy"],
        authority=case["authority"],
        nonce_store=_FirstUseStore(),
        now=(lambda value=case["now"]: value),
    )
    result = await verify_request(
        VerifiableRequest(
            method=case["method"],
            url=case["url"],
            headers=headers,
            raw_body=raw_body,
        ),
        policy,
    )
    return {
        "id": case["id"],
        "ok": result.ok,
        "code": result.code,
        # 401 or 503 — the authority rule turns on which of the two a
        # misconfiguration gets, so the driver has to be able to see it.
        "status": result.status,
        "wallet": result.wallet,
        "observed_profile": result.observed_profile,
    }


def verify(cases):
    async def run():
        return [await _verify_one(case) for case in cases]

    return {"runtime": "python", "results": asyncio.run(run())}


def build_envelope(cases):
    """Build the ``/verify`` and ``/settle`` bodies this wire has to travel in.

    The driver supplies **every** field — payload, requirements, both networks,
    the payer's marker, the pin — so neither SDK falls back on a default the
    other one does not share. This agent only calls the public selection API.

    A raise is a RESULT, not a crash: ``pin=2`` on a network with no CAIP-2 form
    has to fail, and whether the two SDKs fail on the same wires is exactly the
    kind of divergence this phase exists to catch.

    The import is deferred rather than top-level: ``uvd_x402_sdk.envelope`` ships
    from 0.74.0, and a checkout without it must fail HERE, naming the fix, rather
    than taking down the phases that do not need it.

    ``payloadV2``, when the driver sends one, is handed over as the **raw dict**
    rather than through ``PaymentPayload``. That is not a shortcut: a v2 payload
    is ``{x402Version, resource, accepted, payload}`` with **no top-level
    network at all**, and ``PaymentPayload`` requires ``network`` — building one
    here would put back exactly the field whose absence is under test, and the
    cable would pass while proving nothing. ``resolve_envelope_version`` takes a
    ``Mapping`` since 0.75.0 (``PayloadLike``), which is what makes this
    possible; against 0.74.0 it raises, and that is the correct answer for a
    checkout that has not got the fix.
    """
    try:
        from uvd_x402_sdk.envelope import (
            build_settle_request_for_version,
            build_verify_request_for_version,
            resolve_envelope_version,
        )
        from uvd_x402_sdk.models import PaymentPayload, PaymentRequirements
    except Exception as exc:  # noqa: BLE001 - the message IS the product here
        die(
            "the Python SDK has no envelope selection: "
            f"{type(exc).__name__}: {exc}. "
            "`uvd_x402_sdk.envelope` ships from 0.74.0 — update the checkout at "
            "UVD_X402_PY_ROOT. This agent does NOT skip: without it the two "
            "SDKs' envelopes are unchecked against each other, which is the "
            "whole point of this phase."
        )
        return None

    results = []
    for case in cases:
        payload = case.get("payloadV2") or PaymentPayload(
            x402Version=case["marker"],
            scheme=case["scheme"],
            network=case["payloadNetwork"],
            payload=case["payload"],
        )
        requirements = PaymentRequirements(
            **{**case["requirements"], "network": case["requirementsNetwork"]}
        )
        try:
            version = resolve_envelope_version(payload, requirements, case.get("pin", "auto"))
            results.append(
                {
                    "id": case["id"],
                    "version": version,
                    "verify": build_verify_request_for_version(payload, requirements, version),
                    "settle": build_settle_request_for_version(payload, requirements, version),
                }
            )
        except Exception as exc:  # noqa: BLE001 - a refusal is a comparable result
            results.append({"id": case["id"], "error": f"{exc}"})
    return {"runtime": "python", "results": results}


def price_network(cases):
    """Turn a price written in DOLLARS into the atomic amount, or refuse.

    The mirror of the TypeScript agent's ``price_network``. Phases 1-6 compare
    how the two SDKs SHAPE a request and never what either would CHARGE, which
    is how both of them scaled a USD price by the settlement token's decimals
    on a chain that settles in native XRP -- ``$10.00`` billed as 10 XRP, in
    both languages, with every check green.

    A refusal is a comparable RESULT, not a crash.
    """
    try:
        from uvd_x402_sdk.networks.base import get_network
    except Exception as exc:  # noqa: BLE001 - the message IS the product here
        die(f"the Python SDK has no network registry: {type(exc).__name__}: {exc}")
        return None

    results = []
    for case in cases:
        try:
            network = get_network(case["network"])
            if network is None:
                raise ValueError(f"unknown network: {case['network']}")
            amount = network.get_token_amount(float(case["amount"]))
            results.append(
                {
                    "id": case["id"],
                    "amount": str(amount),
                    "asset": network.usdc_address or None,
                }
            )
        except Exception as exc:  # noqa: BLE001 - a refusal is a comparable result
            results.append({"id": case["id"], "error": f"{exc}"})
    return {"runtime": "python", "results": results}


class _CapturaElDocumento:
    """A ``WalletAdapter`` that signs AND keeps the document it was handed.

    The SDK builds the EIP-712 document and passes it to the wallet; nothing
    else in the API returns it. That document is what a browser receives, and
    the one field that decides whether a browser can sign it -- ``primaryType``
    -- does not enter the digest, so no signature comparison can see it.
    """

    def __init__(self, inner):
        self._inner = inner
        self.documento = None

    def get_address(self):
        return self._inner.get_address()

    def sign_typed_data(self, typed_data):
        self.documento = typed_data
        return self._inner.sign_typed_data(typed_data)


def describe_document(td):
    """The METADATA of the document -- what a signature cannot prove.

    Deliberately NOT the message values: this runtime signs ``nonce`` as bytes
    and the TypeScript one as a hex string, so comparing messages would report
    a divergence that does not exist. The signature bytes already prove the
    message is identical; the envelope around it is what this reports.
    """
    if not isinstance(td, dict):
        return None
    return {
        "keys": sorted(td),
        "primaryType": td.get("primaryType"),
        "typeNames": sorted(td.get("types") or {}),
        # The message travels too, THROUGH json.dumps -> JSON.parse, which is
        # the point: a uint written as a number instead of a string loses
        # precision on the Node side the moment a 32-byte salt crosses, and a
        # browser fed that document signs a different struct silently.
        "message": td.get("message"),
    }


def sign_lifecycle(cases):
    """Sign an escrow lifecycle order (``release`` / ``refundInEscrow``).

    The mirror of the TypeScript agent's ``signLifecycle``. Phases 1-7 are all
    ERC-8128 and pricing: none of them touches escrow, so a TypeScript that
    signed a DIFFERENT ``LifecycleOrder`` than this one would have left every
    check green. The order decides who may move money that is already
    deposited, so agreement has to be measured, not assumed.

    The key comes from the driver and is the synthetic 0x11*32 test key; it has
    never held funds.
    """
    try:
        from uvd_x402_sdk.escrow_signing import build_lifecycle_auth
    except Exception as exc:  # noqa: BLE001 - the message IS the product here
        die(
            "the Python SDK cannot sign lifecycle orders: "
            f"{type(exc).__name__}: {exc}. Needs uvd-x402-sdk >= 0.78.0."
        )
        return None

    results = []
    for case in cases:
        try:
            firmante = _CapturaElDocumento(EnvKeyAdapter(case["privateKey"]))
            auth = build_lifecycle_auth(
                action=case["action"],
                payment_info=case["paymentInfo"],
                payer=case["payer"],
                amount=int(case["amount"]),
                chain_id=int(case["chainId"]),
                wallet=firmante,
                deadline=case.get("deadline"),
                nonce=case.get("nonce"),
                now=case.get("now"),
            )
            results.append(
                {"id": case["id"], **auth, "document": describe_document(firmante.documento)}
            )
        except Exception as exc:  # noqa: BLE001 - a refusal is a comparable result
            results.append({"id": case["id"], "error": f"{exc}"})
    return {"runtime": "python", "results": results}


def sign_typed_data_text(cases):
    """Sign EIP-712 typed data handed over as JSON TEXT.

    The mirror of the TypeScript agent's ``signTypedDataText``, which hands the
    text to ``EnvKeyAdapter.signTypedData``. Here ``json.loads`` reads it, and
    it keeps every digit of an integer written as a JSON number; then
    ``EnvKeyAdapter.sign_typed_data`` signs the document.
    """
    results = []
    for case in cases:
        try:
            documento = json.loads(case["typedData"])
            signed = EnvKeyAdapter(case["privateKey"]).sign_typed_data(documento)
            results.append({"id": case["id"], "signature": signed["signature"]})
        except Exception as exc:  # noqa: BLE001 - a refusal is a comparable result
            results.append({"id": case["id"], "error": f"{exc}"})
    return {"runtime": "python", "results": results}


def usdc_domains():
    """``escrow_signing.VERIFIED_USDC_DOMAINS``, keyed as JSON keys it."""
    from uvd_x402_sdk.escrow_signing import VERIFIED_USDC_DOMAINS

    return {
        "runtime": "python",
        "table": {
            str(chain_id): {"name": name, "version": version}
            for chain_id, (name, version) in VERIFIED_USDC_DOMAINS.items()
        },
    }


def escrow_pre_auth(cases):
    """Sign the escrow pre-auth lock (``build_escrow_pre_auth``).

    The mirror of the TypeScript agent's ``escrowPreAuth``: the domain handed to
    the wallet, or the refusal and whether anything was signed first. The key is
    the driver's synthetic 0x11*32 test key; it has never held funds.
    """
    from uvd_x402_sdk.escrow_signing import build_escrow_pre_auth

    results = []
    for case in cases:
        firmante = _CapturaElDocumento(EnvKeyAdapter(case["privateKey"]))
        firmante.documento = None
        try:
            net = dict(case["networkConfig"])
            typehash = net.pop("payment_info_typehash")
            header = build_escrow_pre_auth(
                {"escrow": {"networks": {case["network"]: net}, "payment_info_typehash": typehash}},
                case["network"],
                firmante.get_address(),
                case["receiver"],
                Decimal(int(case["amountAtomic"])) / Decimal(10**6),
                None,
                firmante,
            )
            results.append(
                {
                    "id": case["id"],
                    "domain": (firmante.documento or {}).get("domain"),
                    "network": json.loads(header).get("paymentRequirements", {}).get("network"),
                }
            )
        except Exception as exc:  # noqa: BLE001 - a refusal is a comparable result
            results.append(
                {"id": case["id"], "error": f"{exc}", "signed": firmante.documento is not None}
            )
    return {"runtime": "python", "results": results}


def _salt_input(spec):
    """The Python value a salt case describes.

    The mirror of the TypeScript agent's ``saltInput``. JSON alone cannot carry
    bytes, so the driver describes each input and each agent builds it. An input
    this agent cannot build (a JavaScript ``number``, which the driver marks as
    TypeScript only) is a driver bug, not a refusal: it ends the run. A
    ``float`` is Python only.
    """
    kind = spec.get("type")
    if kind == "str":
        return spec["value"]
    if kind == "int":
        return int(spec["value"])
    if kind == "float":
        return float(spec["value"])
    if kind == "bytes":
        return bytes.fromhex(spec["hex"])
    if kind == "bool":
        return spec["value"]
    if kind == "null":
        return None
    die(f"salt input type {kind!r} has no Python form")


def read_salts(cases):
    """Read each salt through the SDK's ``canonical_salt``.

    The mirror of the TypeScript agent's ``readSalts``: the canonical hex, or the
    refusal with its exception type, so the driver can tell the SDK's own
    ``ValueError`` (a subclass counts) from a crash.
    """
    try:
        import uvd_x402_sdk
        from uvd_x402_sdk import canonical_salt
    except ImportError as exc:
        die(
            f"this Python SDK has no canonical_salt ({exc}): it ships from "
            "uvd-x402-sdk 0.115.0. This agent does NOT skip."
        )
    results = []
    for case in cases:
        value = _salt_input(case["input"])
        try:
            results.append({"id": case["id"], "salt": canonical_salt(value)})
        except Exception as exc:  # noqa: BLE001 - a refusal is a comparable result
            kind = "ValueError" if isinstance(exc, ValueError) else type(exc).__name__
            results.append({"id": case["id"], "error": f"{exc}", "errorType": kind})
    return {"runtime": "python", "version": uvd_x402_sdk.__version__, "results": results}


def main() -> None:
    try:
        request = json.loads(sys.stdin.read())
        op = request.get("op")
        if op == "describe":
            response = describe()
        elif op == "sign":
            response = sign(request["cases"])
        elif op == "verify":
            response = verify(request["cases"])
        elif op == "build_envelope":
            response = build_envelope(request["cases"])
        elif op == "price_network":
            response = price_network(request["cases"])
        elif op == "sign_lifecycle":
            response = sign_lifecycle(request["cases"])
        elif op == "sign_typed_data_text":
            response = sign_typed_data_text(request["cases"])
        elif op == "usdc_domains":
            response = usdc_domains()
        elif op == "escrow_pre_auth":
            response = escrow_pre_auth(request["cases"])
        elif op == "canonical_salt":
            response = read_salts(request["cases"])
        else:
            die(f"unknown op: {op!r}")
            return
        sys.stdout.write(json.dumps(response))
        sys.stdout.flush()
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001
        import traceback

        die(f"python agent failed: {type(exc).__name__}: {exc}\n{traceback.format_exc()}")


if __name__ == "__main__":
    main()
