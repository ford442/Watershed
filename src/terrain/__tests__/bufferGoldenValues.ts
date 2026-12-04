/** Goldens for bufferGoldens.test.ts — regenerate deliberately (see there). */

export interface BufferDigest {
  hash: string;
  /** Elements across the arrays hashed (bytes for an ArrayBuffer). */
  length: number;
  byteLength: number;
}

export const BUFFER_GOLDENS: Record<string, BufferDigest> = {
  'glacial#0 meshes': { hash: '830416fc3a71338e0820ef4d441858a835a107dc5d4afb0cf761b08076b34cf5', length: 107549, byteLength: 358652 },
  'glacial#0 placements': { hash: '78c9bedb52148c31b74d73c96bed03d16b6900e3c028f310134e79ad1fc5e218', length: 45684, byteLength: 45684 },
  'glacial#0 eroded': { hash: '1eb7cb18bf7bdd46396537d10873dd50b2353cf7cee4f1a44182844584d46811', length: 107549, byteLength: 358652 },
  'glacial#7 meshes': { hash: 'efa706a4251804cbc815502549bd1d3a2cae133e1c348f72ecfaf5d476e52ddd', length: 109710, byteLength: 365832 },
  'glacial#7 placements': { hash: '4db08c76a8800a3d61cc86f35b50ad71f1357e2d96ffc265469850df7d3408f0', length: 33384, byteLength: 33384 },
  'glacial#7 eroded': { hash: 'bb5c3e5890b53555ef5ea388c15880462181cdf5554c9a51ba2bec4ec2fbf244', length: 109710, byteLength: 365832 },
  'glacial#20 meshes': { hash: '531522ff1cf377cd6530b29f6cf50f384d737309641ec2b20e036a1193b6c410', length: 112422, byteLength: 374856 },
  'glacial#20 placements': { hash: '1926fc22ee3430a623b9103ace9465b848ca72fbe1e9a97282e8a3c88bd94512', length: 105984, byteLength: 105984 },
  'glacial#20 eroded': { hash: '8ab94a8043299a668ebc98f22389ad6de36ce365e48606c04d32e6cecdecbd83', length: 112422, byteLength: 374856 },
  'lumber#0 meshes': { hash: 'f408f03e7e05d83a7feb46038dec347abaa4fab29241ef3ece1dd89a557b1f05', length: 107549, byteLength: 358652 },
  'lumber#0 placements': { hash: 'ba85584d4385a895d1b607ba3f9a03312a7be96402e7df65e7d8f92df3553110', length: 108624, byteLength: 108624 },
  'lumber#0 eroded': { hash: 'c39a5f06e46fddc2e512f2a5d35a38e6b0e618116e6d2fdb85d00867563f3d99', length: 107549, byteLength: 358652 },
  'lumber#7 meshes': { hash: 'aa4ef816bd83d5a5814c563da7eae1772091d6a1a4e8f510884014fee9a161fe', length: 109710, byteLength: 365832 },
  'lumber#7 placements': { hash: 'ffd585ed6b82f5f5490c560734ba461293d4eebdbe4ba9846de0aa99628f40da', length: 100884, byteLength: 100884 },
  'lumber#7 eroded': { hash: '911f1bc45203efa57ef2ae0cbc43bf027a543ae479276d177201b6acc302835a', length: 109710, byteLength: 365832 },
  'lumber#20 meshes': { hash: '8d4e9235422bd247c2a6c1f4245af314dc69f2531857ffc94707a7373d1f6493', length: 112422, byteLength: 374856 },
  'lumber#20 placements': { hash: '59a523a955ae4b4a150717e5bb7f5c04305ac92bd1e7a68e424a636da58f0b3c', length: 88524, byteLength: 88524 },
  'lumber#20 eroded': { hash: 'fd7c8e1e7c711ad6be1e8f972541877333005ac3006400fb009064e96850cabe', length: 112422, byteLength: 374856 },
  'meander#-3 meshes': { hash: 'ecedc5a0c0d538a1432ce35675d964c7d270f5ae9fac3de7e8d7e6d22d72d67e', length: 105528, byteLength: 351912 },
  'meander#-3 placements': { hash: '212fe0862a8932ad7b524679f7493947c6c8ad3b3d206f6299b012e2c808b3c9', length: 37344, byteLength: 37344 },
  'meander#-3 eroded': { hash: 'a6e33806d20afb9568f7fb958cbbcaa628c1d7a70696d62802ebfa733277ff84', length: 105528, byteLength: 351912 },
  'meander#4 meshes': { hash: '56f6a2a2dc3837dccb5c58e48f475ecb79993bbfb54a6cede5591c32a8373b74', length: 109710, byteLength: 365832 },
  'meander#4 placements': { hash: 'd053bc30c8059db72ad56d0a5c036581295aebaa0e41464302ebe7bf4ad92bde', length: 88704, byteLength: 88704 },
  'meander#4 eroded': { hash: 'ad267c876d140a10a93be4d87a282dedfb947494c15ccfde0cfc24ab1c7cf391', length: 109710, byteLength: 365832 },
  'meander#20 meshes': { hash: 'db1a9e483fb09f4345b8fc449cd56a69a143f04d4d9850bd3a32ae20c7fdfe72', length: 112422, byteLength: 374856 },
  'meander#20 placements': { hash: 'a74724c4f38c8d9072934dbd1ed46098966270668e493dbc69fc259bf8905477', length: 59484, byteLength: 59484 },
  'meander#20 eroded': { hash: '9acb7f1e3ff1246fd70cac9fc1fd7a5ec767910de397dec541f29350708ce228', length: 112422, byteLength: 374856 },
  'hydro#0 meshes': { hash: '6c8e8cf830fb5684e677c392138ece1868062eba3ed3eea688e52ba5cf25a11e', length: 107549, byteLength: 358652 },
  'hydro#0 placements': { hash: 'd0ae08f80bf8d164d09a6a83dd9586c9f2cffc79acb0a7951276027f9923ee6b', length: 88404, byteLength: 88404 },
  'hydro#0 eroded': { hash: '8a99b7f2d32ca4bb0caa560c4ea52142d375f42b4c3a9c6491e31542c8909930', length: 107549, byteLength: 358652 },
  'hydro#7 meshes': { hash: 'e1365dd1e24449dbd9b557ff5afc791897a45998ca4b7fe8fe1a2d7af8186b33', length: 109710, byteLength: 365832 },
  'hydro#7 placements': { hash: 'a17315c9c593132e0b5fb4b88eb2beacfc94d1868b173e3a77407c34d8dd59c9', length: 37284, byteLength: 37284 },
  'hydro#7 eroded': { hash: '511d855bd34b178334ecc6e2d97b37e6a982fbc3b5ef6d45f76bc06464d88977', length: 109710, byteLength: 365832 },
  'hydro#20 meshes': { hash: '595ce449ae7d1a3e5014a68a472ac1db9bce92caa5a760d475f81d6be78650b9', length: 112422, byteLength: 374856 },
  'hydro#20 placements': { hash: 'a652a4a8181e9a85caacfa8ff4886bb55e51c7c09648bb6f2d639855d4927595', length: 98604, byteLength: 98604 },
  'hydro#20 eroded': { hash: 'e5863413f728aeafb7ac7f31301042b36a41dd5d9635e3739024908877013447', length: 112422, byteLength: 374856 },
  'delta#0 meshes': { hash: '79d9f434190b24f82cbf605cc07d1bf2a1b51d955b55fd2fc56833badbf96424', length: 107549, byteLength: 358652 },
  'delta#0 placements': { hash: 'f788761d727bc17f2ee32a3e3379bf0537b75364374c703ec79fd369c80201c7', length: 90444, byteLength: 90444 },
  'delta#0 eroded': { hash: '02c20a24819cd17af62e7fb49e37c0ccd8ff1083669e532988daf68327713aeb', length: 107549, byteLength: 358652 },
  'delta#7 meshes': { hash: '3aed5705d52e497a9b90415c4664e7125a0087081a7528a15205b144553cd70e', length: 109710, byteLength: 365832 },
  'delta#7 placements': { hash: '915139dfe82d086be4be9e0fa5fb3bfa964462f79d459c41ccd13e210da68076', length: 95664, byteLength: 95664 },
  'delta#7 eroded': { hash: 'c824855edbefa8b5c08eb3700a17b59f3e76da9b07847a55caf17a70e01e5524', length: 109710, byteLength: 365832 },
  'delta#20 meshes': { hash: '46eb0debfbd6b2229d0cf8da56b835a7f6ad3bc02d92cfbb574ed97b0416b2fe', length: 112422, byteLength: 374856 },
  'delta#20 placements': { hash: '80f07da1d34ab35f519ed363099941b3888f3ce6cd19a553ba044ca383daa3bc', length: 83064, byteLength: 83064 },
  'delta#20 eroded': { hash: '71a5739bfbcd0758ad0ba0d45523050cfc04b82b9dcd05a6724845a530fcbc28', length: 112422, byteLength: 374856 },
};
