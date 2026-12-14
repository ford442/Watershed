/** Goldens for bufferGoldens.test.ts — regenerate deliberately (see there). */

export interface BufferDigest {
  hash: string;
  /** Elements across the arrays hashed (bytes for an ArrayBuffer). */
  length: number;
  byteLength: number;
}

export const BUFFER_GOLDENS: Record<string, BufferDigest> = {
  'glacial#0 meshes': { hash: '604a082e3ee6a00b8bd9362df5999af1d14030e6f696315fd6bf4287e86164b0', length: 113072, byteLength: 380744 },
  'glacial#0 placements': { hash: '78c9bedb52148c31b74d73c96bed03d16b6900e3c028f310134e79ad1fc5e218', length: 45684, byteLength: 45684 },
  'glacial#0 eroded': { hash: '3378dc7d0e1bd5969b9605d0eb75ea14800f9fb4360c96b79059fa0c778c19e2', length: 113072, byteLength: 380744 },
  'glacial#7 meshes': { hash: '276007691a41025c5fe10a73937e188deeda09f2e1cb3ac899b08e0d51f7a6c0', length: 115340, byteLength: 388352 },
  'glacial#7 placements': { hash: '4db08c76a8800a3d61cc86f35b50ad71f1357e2d96ffc265469850df7d3408f0', length: 33384, byteLength: 33384 },
  'glacial#7 eroded': { hash: '59a752491dbb7de15d958d3ec2d0ccd34282e4517c47649f2639bc0d01d9fd8a', length: 115340, byteLength: 388352 },
  'glacial#20 meshes': { hash: '98850adadb942be7c6d58abdf6ec518d97353c16ddb7604113a62d538306f841', length: 118200, byteLength: 397968 },
  'glacial#20 placements': { hash: '1926fc22ee3430a623b9103ace9465b848ca72fbe1e9a97282e8a3c88bd94512', length: 105984, byteLength: 105984 },
  'glacial#20 eroded': { hash: 'e6b52fd0e001828b68976b70afff08371d6235499f0ad15007a1fbd57b83e73a', length: 118200, byteLength: 397968 },
  'lumber#0 meshes': { hash: '975179338d13512f78998e69fd9c4a94257961721aad4f2bab4dda0ab04ce52e', length: 113072, byteLength: 380744 },
  'lumber#0 placements': { hash: 'ba85584d4385a895d1b607ba3f9a03312a7be96402e7df65e7d8f92df3553110', length: 108624, byteLength: 108624 },
  'lumber#0 eroded': { hash: '768bf737dbffedec40e2e21611decfc64422f7a95d91224a7555b575f57b1725', length: 113072, byteLength: 380744 },
  'lumber#7 meshes': { hash: 'fcfd08b297c2a9a4902077199f9a29758d69e9ebee187136f9a105c29b5d25f1', length: 115340, byteLength: 388352 },
  'lumber#7 placements': { hash: 'ffd585ed6b82f5f5490c560734ba461293d4eebdbe4ba9846de0aa99628f40da', length: 100884, byteLength: 100884 },
  'lumber#7 eroded': { hash: '77c117316311a7eba9caa6e7b48e4dbd58aa811b9b206c8a1d204714585ee536', length: 115340, byteLength: 388352 },
  'lumber#20 meshes': { hash: 'e68e079dab0213d0b0de7567b200b5361e058841fe1519051e1048fde387f452', length: 118200, byteLength: 397968 },
  'lumber#20 placements': { hash: '59a523a955ae4b4a150717e5bb7f5c04305ac92bd1e7a68e424a636da58f0b3c', length: 88524, byteLength: 88524 },
  'lumber#20 eroded': { hash: 'f33c445169dc0961dda63e43a974b6edabb7376eb12e315e030ae53066695af3', length: 118200, byteLength: 397968 },
  'meander#-3 meshes': { hash: '4972603d1dac21128317d0ce6c9f778a7f4043641d7960ae83e72212773f1702', length: 110944, byteLength: 373576 },
  'meander#-3 placements': { hash: '212fe0862a8932ad7b524679f7493947c6c8ad3b3d206f6299b012e2c808b3c9', length: 37344, byteLength: 37344 },
  'meander#-3 eroded': { hash: '2f5f2127ecd65d7d47215a085e721d0253fde2cfb4eb644d8f21ec3f3cc9495f', length: 110944, byteLength: 373576 },
  'meander#4 meshes': { hash: '7ffc5e0317b23fa211cda504c7e97b9557e67fe98c64d5b4c0533318d4e9a134', length: 115340, byteLength: 388352 },
  'meander#4 placements': { hash: 'd053bc30c8059db72ad56d0a5c036581295aebaa0e41464302ebe7bf4ad92bde', length: 88704, byteLength: 88704 },
  'meander#4 eroded': { hash: '34caf72d547bc61259e5fe7a7f42ccfd53c64e75ea4ffb712ea1200a52d9ec3f', length: 115340, byteLength: 388352 },
  'meander#20 meshes': { hash: 'fc16043904747ca8ba77bf363f6b7ada9dc9054a95a443dde86cc7ebed4aa25a', length: 118200, byteLength: 397968 },
  'meander#20 placements': { hash: 'a74724c4f38c8d9072934dbd1ed46098966270668e493dbc69fc259bf8905477', length: 59484, byteLength: 59484 },
  'meander#20 eroded': { hash: '97c7b5161464b0707107dd79f24cba687a5003d2b46ad3f8bdc311e41760911d', length: 118200, byteLength: 397968 },
  'hydro#0 meshes': { hash: 'f5e73032e9afe19a76b8f6c46b646b15810b8611bd81165b34dc88f46bd2d7ad', length: 113072, byteLength: 380744 },
  'hydro#0 placements': { hash: 'd0ae08f80bf8d164d09a6a83dd9586c9f2cffc79acb0a7951276027f9923ee6b', length: 88404, byteLength: 88404 },
  'hydro#0 eroded': { hash: '83694b8058e77456ad038b8bbf89c09c595c9e7cb2808368bc5ed64eaeb5d2e7', length: 113072, byteLength: 380744 },
  'hydro#7 meshes': { hash: '90cd3afbb7f40e4b860fcc5a45ebb6ca82d5e8c01d5d0f3711297e3c6d6ba46d', length: 115340, byteLength: 388352 },
  'hydro#7 placements': { hash: 'a17315c9c593132e0b5fb4b88eb2beacfc94d1868b173e3a77407c34d8dd59c9', length: 37284, byteLength: 37284 },
  'hydro#7 eroded': { hash: '8d8c7272d9cd40e9b54dd316ccaf7c7c1ac98c2f8534789ce6669b28a5e8921e', length: 115340, byteLength: 388352 },
  'hydro#20 meshes': { hash: 'feaee6bcf412c1183e12498c82bdfa8ea442b048811717446c7281958c4fdca7', length: 118200, byteLength: 397968 },
  'hydro#20 placements': { hash: 'a652a4a8181e9a85caacfa8ff4886bb55e51c7c09648bb6f2d639855d4927595', length: 98604, byteLength: 98604 },
  'hydro#20 eroded': { hash: 'd31e19dd81e423586674ac69ae30735f5235d996c26415ad81a7fbd4e94ab922', length: 118200, byteLength: 397968 },
  'delta#0 meshes': { hash: 'b28b7ca62fadc29e19934ea19dbf34ff47a7bdc886043246797cdf12acd37bcc', length: 113072, byteLength: 380744 },
  'delta#0 placements': { hash: 'f788761d727bc17f2ee32a3e3379bf0537b75364374c703ec79fd369c80201c7', length: 90444, byteLength: 90444 },
  'delta#0 eroded': { hash: '393c5482c2aa660a81f0c600415bc7ea05dc4295746777ba8ee25b36b7126ee6', length: 113072, byteLength: 380744 },
  'delta#7 meshes': { hash: '663f25d27cb220da4a1732c8ad6cbf9983dc856af132c17308e6d27f0b4c0db7', length: 115340, byteLength: 388352 },
  'delta#7 placements': { hash: '915139dfe82d086be4be9e0fa5fb3bfa964462f79d459c41ccd13e210da68076', length: 95664, byteLength: 95664 },
  'delta#7 eroded': { hash: '0e2ad9a4cf29f68cbe2b325d8312ba46c0b28b874c6251ba695545945f9c7455', length: 115340, byteLength: 388352 },
  'delta#20 meshes': { hash: '50c87ba69100b03e446bb44ced42b66b1291558ace46f64f471cbac5acd97ea5', length: 118200, byteLength: 397968 },
  'delta#20 placements': { hash: '80f07da1d34ab35f519ed363099941b3888f3ce6cd19a553ba044ca383daa3bc', length: 83064, byteLength: 83064 },
  'delta#20 eroded': { hash: 'efa5e6fcd4f805ee44bf418105b27e855da016989bea62b7d0c4246064bfbdd9', length: 118200, byteLength: 397968 },
};
