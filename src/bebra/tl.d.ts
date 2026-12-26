export type TlObject = { _: string } & Record<string, any>;

type Codec = {
  methods: Map<string, unknown>;
  encodeMethod: (method: string, params: Record<string, any>) => Uint8Array;
  decodeResult: (method: string, params: Record<string, any>, bytes: Uint8Array) => any;
  encode: (type: string, value: TlObject) => Uint8Array;
};

export default function makeTl(schemaText: string): Codec;
