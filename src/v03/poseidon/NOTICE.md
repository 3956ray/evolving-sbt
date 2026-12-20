# Third-party notices

[poseidon-solidity](https://github.com/vimwitch/poseidon-solidity) 0.0.5, PoseidonT4.sol,
original file SHA-256 `289e22a19a20bcec7519e29d172b8c1624b65ac6140d1982fe029254e1600a8f`.
The adaptation uses one fixed-size external calldata argument, rejects non-canonical inputs
and reads its three words after the selector. Round arithmetic and parameters are unchanged.

[poseidon-lite](https://github.com/chancehudson/poseidon-lite) 0.3.0 supplies the t=10
parameters. Run `node tools/state/parameters.mjs` after `make v03-deps` to check their
serialization against the pinned M0 source. Neither dependency is represented as audited.

MIT License

Copyright (c) Chance Hudson

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
