# Engine build

`butterscotch.mjs` and `butterscotch.wasm` are an unmodified build of
[Butterscotch](https://github.com/ButterscotchRunner/Butterscotch) (AGPL-3.0, see BUTTERSCOTCH-LICENSE.txt).

- Source: https://github.com/ButterscotchRunner/Butterscotch/tree/6d72972be623e13c7871e233d508cdccec260eff
- Toolchain: Emscripten 4.0.1, LLVM 20, Binaryen 121
- Commands:

```
emcmake cmake -B build -G Ninja -DPLATFORM=web -DBACKEND=web -DCMAKE_BUILD_TYPE=Release
cmake --build build
```
